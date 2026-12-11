"""
Stateless AI Services v1 Multi-Modal & NLP Endpoints:
  - POST /api/v1/interpret       (Hindi/Hinglish/English Kirana NLP parser)
  - POST /api/v1/voice/transcribe (Configurable STT; returns HTTP 503 if unconfigured)
  - POST /api/v1/ocr/parse-bill   (pytesseract + Pillow OCR; returns HTTP 503 if unconfigured)

All endpoints are strictly stateless (no ledger writes; PostgreSQL in core-engine
is the single source of truth), enforce an 8 MB media size cap, and validate
remote media URLs against SSRF before fetching.
"""

from __future__ import annotations

import io
import ipaddress
import json
import os
import re
import shutil
import socket
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field

MAX_MEDIA_BYTES = 8 * 1024 * 1024  # 8 MB hard limit
FETCH_TIMEOUT_SECONDS = 15

router = APIRouter(prefix="/api/v1", tags=["v1-multimodal"])


# ---------------------------------------------------------------------------
# SSRF-safe Media Fetching
# ---------------------------------------------------------------------------

def _allowed_ssrf_hosts() -> set[str]:
    raw = os.getenv("SSRF_ALLOWED_HOSTS", "")
    return {h.strip().lower() for h in raw.split(",") if h.strip()}


def validate_media_url(url: str) -> str:
    """Validate that a media URL is http(s) and does not resolve to internal/reserved IPs."""
    if not url or not isinstance(url, str):
        raise HTTPException(status_code=400, detail="Media URL is required")

    parsed = urllib.parse.urlparse(url.strip())
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(status_code=400, detail="Only http and https media URLs are allowed")

    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise HTTPException(status_code=400, detail="Media URL is missing a valid hostname")

    if host in _allowed_ssrf_hosts():
        return url.strip()

    if host in ("localhost", "localhost.localdomain", "metadata.google.internal"):
        raise HTTPException(status_code=400, detail=f"Blocked internal media URL host: {host}")

    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        addr_info = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise HTTPException(status_code=400, detail=f"Could not resolve media URL host '{host}': {exc}")

    if not addr_info:
        raise HTTPException(status_code=400, detail=f"Could not resolve media URL host '{host}'")

    for entry in addr_info:
        ip_str = entry[4][0]
        try:
            ip = ipaddress.ip_address(ip_str)
        except ValueError:
            raise HTTPException(status_code=400, detail=f"Invalid resolved IP address: {ip_str}")

        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            raise HTTPException(
                status_code=400,
                detail=f"Blocked SSRF target address ({ip_str}) for media URL host '{host}'",
            )

    return url.strip()


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        validate_media_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch_media_bytes(url: str, max_bytes: int = MAX_MEDIA_BYTES) -> Tuple[bytes, str]:
    """Validate URL against SSRF and download up to max_bytes."""
    safe_url = validate_media_url(url)
    opener = urllib.request.build_opener(_SafeRedirectHandler)
    req = urllib.request.Request(
        safe_url,
        headers={"User-Agent": "DukaanMitra-AI-Services/1.0"},
        method="GET",
    )
    try:
        with opener.open(req, timeout=FETCH_TIMEOUT_SECONDS) as resp:
            content_length = resp.headers.get("Content-Length")
            if content_length and content_length.isdigit() and int(content_length) > max_bytes:
                raise HTTPException(status_code=413, detail=f"Media exceeds {max_bytes // (1024 * 1024)} MB limit")

            chunks: List[bytes] = []
            total = 0
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise HTTPException(status_code=413, detail=f"Media exceeds {max_bytes // (1024 * 1024)} MB limit")
                chunks.append(chunk)

            content_type = resp.headers.get("Content-Type", "application/octet-stream")
            return b"".join(chunks), content_type
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to fetch media URL: {type(exc).__name__}: {exc}")


# ---------------------------------------------------------------------------
# 1. Stateless NLP Interpret Endpoint (/api/v1/interpret)
# ---------------------------------------------------------------------------

class InterpretRequest(BaseModel):
    command: str = Field(min_length=1, max_length=4000)
    context: Optional[Dict[str, Any]] = None


_UNIT_PATTERN = r"(?:kg|kilo|g|gm|gram|l|ltr|litre|liter|ml|pkt|packet|packets|pcs|piece|pieces|bag|bags|bottle|bottles|box|boxes|dozen)"


def parse_order_items(text: str) -> List[Dict[str, Any]]:
    """Extract item quantities and names from natural Hinglish/English order phrases."""
    items: List[Dict[str, Any]] = []
    segments = re.split(r"(?:\baur\b|\band\b|,|\n|&)", text, flags=re.IGNORECASE)
    for seg in segments:
        s = seg.strip()
        if not s:
            continue
        m = re.search(
            rf"(\d+(?:\.\d+)?)\s*({_UNIT_PATTERN})?\s+([a-zA-Z\u0900-\u097F][a-zA-Z0-9\u0900-\u097F\s.-]{{1,40}})",
            s,
            flags=re.IGNORECASE,
        )
        if not m:
            continue
        qty = float(m.group(1))
        unit = (m.group(2) or "pcs").lower()
        name = re.sub(
            r"\b(bhej do|bhejo|chahiye|de do|dedo|order|karo|dena|lena|please|pls|ka|ki|ke)\b",
            "",
            m.group(3),
            flags=re.IGNORECASE,
        ).strip(" .,-")
        if len(name) >= 2:
            items.append({"name": name, "quantity": qty, "unit": unit})
    return items


def interpret_text_stateless(command: str, context: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Deterministic stateless NLP interpreter for Kirana commerce & Khata commands."""
    raw = command.strip()
    lower = raw.lower()

    # 1. Udhaar / Khata credit entry
    if any(k in lower for k in ("udhaar", "udhar", "credit", "baki", "khata", "khate")):
        amt_match = re.search(r"(?:₹|rs\.?|rupees?|inr)?\s*(\d+(?:,\d+)*(?:\.\d{1,2})?)", lower)
        amount = float(amt_match.group(1).replace(",", "")) if amt_match else None
        stop_words = {
            "udhaar", "udhar", "credit", "baki", "khata", "khate", "ko", "ka", "ki",
            "diya", "likho", "chadhao", "rs", "rupees", "inr", "sale", "me", "mein",
        }
        customer_name = None
        for w in raw.split():
            clean = re.sub(r"[^\w\u0900-\u097F]", "", w)
            if clean and clean.lower() not in stop_words and not clean.replace(".", "", 1).isdigit():
                customer_name = clean
                break
        if amount and amount > 0:
            return {
                "action": "UDHAAR_ENTRY",
                "intent": "UDHAAR_ENTRY",
                "customer_name": customer_name,
                "amount": amount,
                "mode": "UDHAAR",
                "items": [],
                "total": amount,
                "confidence": 0.92,
                "raw_text": raw,
            }

    # 2. Jama / payment received
    if any(k in lower for k in ("jama", "vasooli", "settle", "paid back", "received from")):
        amt_match = re.search(r"(?:₹|rs\.?|rupees?|inr)?\s*(\d+(?:,\d+)*(?:\.\d{1,2})?)", lower)
        amount = float(amt_match.group(1).replace(",", "")) if amt_match else None
        mode = "UPI" if any(k in lower for k in ("upi", "online", "phonepe", "paytm", "gpay")) else "CASH"
        if amount and amount > 0:
            return {
                "action": "JAMA_ENTRY",
                "intent": "JAMA_ENTRY",
                "customer_name": None,
                "amount": amount,
                "mode": mode,
                "items": [],
                "total": amount,
                "confidence": 0.92,
                "raw_text": raw,
            }

    # 3. Shorthand Khata entry: "Rahul 500 chini"
    khata_short = re.match(r"^([a-zA-Z\u0900-\u097F]{2,})\s+(\d+(?:\.\d{1,2})?)(?:\s+(.+))?$", raw)
    if khata_short:
        person = khata_short.group(1)
        amount = float(khata_short.group(2))
        note = (khata_short.group(3) or "").strip()
        reserved = {"sale", "cash", "upi", "card", "add", "stock", "total", "bill", "item", "qty"}
        if amount > 0 and person.lower() not in reserved:
            return {
                "action": "UDHAAR_ENTRY",
                "intent": "UDHAAR_ENTRY",
                "customer_name": person,
                "amount": amount,
                "mode": "UDHAAR",
                "note": note or None,
                "items": [],
                "total": amount,
                "confidence": 0.86,
                "raw_text": raw,
            }

    # 4. Instant sale (cash / UPI / currency symbol)
    if any(k in lower for k in ("sale", "bikri", "mila", "paid", "received", "phonepe", "gpay", "paytm", "upi", "cash")) or re.search(r"(?:₹|rs\.?|rupees?|inr)", lower):
        amt_match = re.search(r"(?:₹|rs\.?|rupees?|inr)?\s*(\d+(?:,\d+)*(?:\.\d{1,2})?)", lower)
        if amt_match:
            amount = float(amt_match.group(1).replace(",", ""))
            if amount > 0:
                mode = "UPI" if any(k in lower for k in ("upi", "online", "phonepe", "paytm", "gpay")) else "CASH"
                return {
                    "action": "INSTANT_SALE",
                    "intent": "INSTANT_SALE",
                    "customer_name": None,
                    "amount": amount,
                    "mode": mode,
                    "items": [],
                    "total": amount,
                    "confidence": 0.9,
                    "raw_text": raw,
                }

    # 5. Inventory intent
    if any(k in lower for k in ("stock", "inventory", "aa gaya", "aaya hai", "khatam", "low stock")):
        return {
            "action": "INVENTORY_INTENT",
            "intent": "INVENTORY_INTENT",
            "customer_name": None,
            "amount": None,
            "mode": "UNKNOWN",
            "items": parse_order_items(raw),
            "total": None,
            "confidence": 0.8,
            "raw_text": raw,
        }

    # 6. Order creation with items: e.g. "2 packet amul milk aur 1 kg atta bhej do"
    order_items = parse_order_items(raw)
    if order_items:
        return {
            "action": "CREATE_ORDER",
            "intent": "CREATE_ORDER",
            "customer_name": None,
            "amount": None,
            "mode": "UNKNOWN",
            "items": order_items,
            "total": None,
            "confidence": 0.82,
            "raw_text": raw,
        }

    return {
        "action": "UNKNOWN",
        "intent": "UNKNOWN",
        "customer_name": None,
        "amount": None,
        "mode": "UNKNOWN",
        "items": [],
        "total": None,
        "confidence": 0.25,
        "raw_text": raw,
    }


@router.post("/interpret")
def interpret_endpoint(body: InterpretRequest):
    return interpret_text_stateless(body.command, body.context)


# ---------------------------------------------------------------------------
# 2. Stateless Voice Transcription Endpoint (/api/v1/voice/transcribe)
# ---------------------------------------------------------------------------

def _transcribe_with_openai_compatible(audio_bytes: bytes, filename: str, language: str) -> Dict[str, Any]:
    api_key = os.getenv("STT_API_KEY") or os.getenv("OPENAI_API_KEY")
    api_url = os.getenv("STT_API_URL", "https://api.openai.com/v1/audio/transcriptions")
    model = os.getenv("STT_MODEL", "whisper-1")
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="STT provider is not configured: missing STT_API_KEY / OPENAI_API_KEY",
        )

    boundary = f"----DukaanMitraBoundary{uuid.uuid4().hex}"
    parts: List[bytes] = []
    parts.append(
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
        f"Content-Type: application/octet-stream\r\n\r\n".encode("utf-8")
        + audio_bytes
        + b"\r\n"
    )
    parts.append(
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="model"\r\n\r\n{model}\r\n'.encode("utf-8")
    )
    if language:
        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="language"\r\n\r\n{language}\r\n'.encode("utf-8")
        )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    payload = b"".join(parts)

    req = urllib.request.Request(
        api_url,
        data=payload,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Upstream STT provider failed: {type(exc).__name__}: {exc}")

    text = (data.get("text") or data.get("transcript") or "").strip()
    if not text:
        raise HTTPException(status_code=502, detail="Upstream STT provider returned empty transcript")

    return {
        "text": text,
        "transcript": text,
        "language": data.get("language") or language or "hi",
        "confidence": float(data.get("confidence", 0.9)),
        "provider": "openai_whisper",
    }


def _transcribe_with_local_whisper(audio_bytes: bytes, language: str) -> Dict[str, Any]:
    try:
        from faster_whisper import WhisperModel  # type: ignore
    except ImportError:
        raise HTTPException(
            status_code=503,
            detail="STT provider 'faster_whisper' is not installed in this environment",
        )

    model_name = os.getenv("STT_MODEL", "base")
    with tempfile.NamedTemporaryFile(suffix=".ogg", delete=True) as tmp:
        tmp.write(audio_bytes)
        tmp.flush()
        model = WhisperModel(model_name, device="cpu", compute_type="int8")
        segments, info = model.transcribe(tmp.name, language=language or None)
        text = " ".join(seg.text.strip() for seg in segments).strip()
        if not text:
            raise HTTPException(status_code=422, detail="Could not transcribe any speech from audio")
        return {
            "text": text,
            "transcript": text,
            "language": getattr(info, "language", language or "hi"),
            "confidence": float(getattr(info, "language_probability", 0.85)),
            "provider": "faster_whisper",
        }


def transcribe_audio_bytes(audio_bytes: bytes, filename: str = "voice.ogg", language: str = "hi") -> Dict[str, Any]:
    provider = os.getenv("STT_PROVIDER", "").strip().lower()
    if not provider:
        if os.getenv("OPENAI_API_KEY") or os.getenv("STT_API_KEY"):
            provider = "openai"
        else:
            raise HTTPException(
                status_code=503,
                detail="STT provider is not configured. Set STT_PROVIDER and provider credentials.",
            )

    if provider in ("openai", "whisper_api", "http"):
        return _transcribe_with_openai_compatible(audio_bytes, filename, language)
    if provider in ("faster_whisper", "local_whisper"):
        return _transcribe_with_local_whisper(audio_bytes, language)

    raise HTTPException(status_code=503, detail=f"Unsupported STT_PROVIDER '{provider}'")


@router.post("/voice/transcribe")
async def voice_transcribe_endpoint(
    request: Request,
    file: Optional[UploadFile] = File(default=None),
    language: Optional[str] = Form(default=None),
):
    content_type = (request.headers.get("content-type") or "").lower()
    audio_bytes: Optional[bytes] = None
    filename = "voice.ogg"
    lang = language or "hi"

    if file is not None:
        audio_bytes = await file.read(MAX_MEDIA_BYTES + 1)
        if len(audio_bytes) > MAX_MEDIA_BYTES:
            raise HTTPException(status_code=413, detail="Audio file exceeds 8 MB limit")
        filename = file.filename or filename
    elif "application/json" in content_type:
        body = await request.json()
        media_url = body.get("media_url") or body.get("audio_url")
        lang = body.get("language") or lang
        if not media_url:
            raise HTTPException(status_code=400, detail="Either 'media_url' or multipart 'file' is required")
        # Validate SSRF first, then check provider config before/after fetch
        safe_url = validate_media_url(media_url)
        # Ensure STT provider is configured before fetching remote media
        provider = os.getenv("STT_PROVIDER", "").strip().lower()
        if not provider and not (os.getenv("OPENAI_API_KEY") or os.getenv("STT_API_KEY")):
            raise HTTPException(
                status_code=503,
                detail="STT provider is not configured. Set STT_PROVIDER and provider credentials.",
            )
        audio_bytes, _ = fetch_media_bytes(safe_url)
    else:
        raise HTTPException(status_code=400, detail="Send JSON {media_url, language} or multipart file upload")

    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Empty audio payload")

    return transcribe_audio_bytes(audio_bytes, filename=filename, language=lang)


# ---------------------------------------------------------------------------
# 3. Stateless Bill OCR Endpoint (/api/v1/ocr/parse-bill)
# ---------------------------------------------------------------------------

def _classify_doc_type(text: str) -> str:
    t = text.lower()
    if re.search(r"(gst(in)?\s*no|tax invoice|invoice no|supplier)", t):
        return "purchase_invoice"
    if re.search(r"(total\b|grand total|amount due|bill to)", t) and re.search(r"(date|item|qty|rate|amount)", t):
        return "bill"
    if re.search(r"(total\b|grand total|amount)", t):
        return "bill"
    if text.strip():
        return "note"
    return "unknown"


def _parse_ocr_line_items(text: str) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    money = r"(?:₹\s*)?(\d+(?:,\d+)*(?:\.\d{1,2})?)(?:\s*(?:₹|rs\.?))?"

    def _num(s: str) -> float:
        return float(s.replace(",", ""))

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or re.match(r"^(total|grand|subtotal|gst|cgst|sgst|igst|date|invoice|bill)\b", line, re.IGNORECASE):
            continue

        # Pattern A: "<name> <qty> x <rate> = <total>"
        m = re.match(rf"^(.+?)\s+(\d+(?:\.\d+)?)\s*[x×*]\s*{money}\s*(?:=)?\s*{money}?", line, re.IGNORECASE)
        if m:
            qty = _num(m.group(2))
            unit_price = _num(m.group(3))
            line_total = _num(m.group(4)) if m.group(4) else round(qty * unit_price, 2)
            items.append({
                "name": m.group(1).strip(" -•*"),
                "quantity": qty,
                "unit_price": unit_price,
                "price": unit_price,
                "line_total": line_total,
                "confidence": 0.9,
            })
            continue

        # Pattern B: "<qty> <name> <rate> <total>"
        m = re.match(rf"^(\d+(?:\.\d+)?)\s+(.+?)\s+{money}\s+{money}$", line, re.IGNORECASE)
        if m:
            items.append({
                "name": m.group(2).strip(" -•*"),
                "quantity": _num(m.group(1)),
                "unit_price": _num(m.group(3)),
                "price": _num(m.group(3)),
                "line_total": _num(m.group(4)),
                "confidence": 0.85,
            })
            continue

        # Pattern C: "<name> ... <amount>"
        m = re.match(rf"^(.+?)\s+{money}$", line, re.IGNORECASE)
        if m and re.search(r"[a-zA-Z\u0900-\u097F]", m.group(1)):
            amt = _num(m.group(2))
            items.append({
                "name": m.group(1).strip(" -•*"),
                "quantity": 1.0,
                "unit_price": amt,
                "price": amt,
                "line_total": amt,
                "confidence": 0.65,
            })

    return items


def _extract_ocr_total(text: str, items: List[Dict[str, Any]]) -> Optional[float]:
    m = re.search(r"(?:grand\s*total|total(?:\s*amount)?|amount\s*due|net\s*payable)\D{0,12}(\d[\d,]*(?:\.\d{1,2})?)", text, re.IGNORECASE)
    if m:
        return float(m.group(1).replace(",", ""))
    if items:
        return round(sum(float(it.get("line_total", 0.0)) for it in items), 2)
    return None


def _ensure_ocr_available():
    try:
        import pytesseract  # type: ignore
        from PIL import Image  # type: ignore
    except ImportError as exc:
        raise HTTPException(
            status_code=503,
            detail=f"OCR provider is not configured (missing Python dependency: {exc.name})",
        )

    tesseract_cmd = getattr(pytesseract.pytesseract, "tesseract_cmd", "tesseract")
    if not shutil.which(tesseract_cmd):
        raise HTTPException(
            status_code=503,
            detail="OCR provider (tesseract binary) is not installed or configured",
        )
    return pytesseract, Image


def extract_bill_from_image_bytes(image_bytes: bytes) -> Dict[str, Any]:
    """Run real pytesseract OCR on image bytes and parse structured bill fields."""
    if not image_bytes:
        raise HTTPException(status_code=400, detail="Empty image payload")
    if len(image_bytes) > MAX_MEDIA_BYTES:
        raise HTTPException(status_code=413, detail="Image exceeds 8 MB limit")

    pytesseract, Image = _ensure_ocr_available()

    try:
        img = Image.open(io.BytesIO(image_bytes))
        raw_text = pytesseract.image_to_string(img) or ""
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Failed to read or OCR image: {type(exc).__name__}: {exc}")

    text = raw_text.strip()[:20000]
    items = _parse_ocr_line_items(text)
    doc_type = _classify_doc_type(text)
    total = _extract_ocr_total(text, items)
    vendor = next((line.strip() for line in text.splitlines() if len(line.strip()) > 3), None)
    confidence = 0.85 if items else (0.7 if text else 0.0)

    return {
        "text": text,
        "doc_type": doc_type,
        "items": items,
        "total": total,
        "vendor": vendor,
        "confidence": confidence,
    }


def extract_bill_from_image_url(image_url: str) -> Dict[str, Any]:
    """Validate URL against SSRF, download image up to 8 MB, and run real OCR."""
    safe_url = validate_media_url(image_url)
    # Fail fast with 503 if OCR is not configured before fetching remote URL
    _ensure_ocr_available()
    image_bytes, _ = fetch_media_bytes(safe_url)
    return extract_bill_from_image_bytes(image_bytes)


@router.post("/ocr/parse-bill")
async def ocr_parse_bill_endpoint(
    request: Request,
    file: Optional[UploadFile] = File(default=None),
):
    content_type = (request.headers.get("content-type") or "").lower()

    if file is not None:
        image_bytes = await file.read(MAX_MEDIA_BYTES + 1)
        if len(image_bytes) > MAX_MEDIA_BYTES:
            raise HTTPException(status_code=413, detail="Image exceeds 8 MB limit")
        return extract_bill_from_image_bytes(image_bytes)

    if "application/json" in content_type:
        body = await request.json()
        image_url = body.get("image_url") or body.get("media_url")
        if not image_url:
            raise HTTPException(status_code=400, detail="Either 'image_url' or multipart 'file' is required")
        return extract_bill_from_image_url(image_url)

    raise HTTPException(status_code=400, detail="Send JSON {image_url} or multipart file upload")
