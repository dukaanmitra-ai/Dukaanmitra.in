"""
Tests for stateless v1 multimodal endpoints (/api/v1/interpret, /api/v1/voice/transcribe,
/api/v1/ocr/parse-bill), SSRF & 8 MB size guardrails, and real OCR extraction in
WhatsAppAiBotGateway.process_incoming_whatsapp_message.
"""

import io
import os
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app as app_module
import dukaanmitra_platform
import superintelligence
import v1_multimodal


class TestV1MultimodalAndRealOcr(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app_module.init_db()
        superintelligence.init_superintelligence_db(app_module.DB_PATH)
        dukaanmitra_platform.init_platform_db(app_module.DB_PATH)
        cls.client = TestClient(app_module.app)

    def test_01_interpret_khata_and_orders(self):
        # Shorthand Khata entry
        r1 = self.client.post("/api/v1/interpret", json={"command": "Rahul 500 chini"})
        self.assertEqual(r1.status_code, 200)
        d1 = r1.json()
        self.assertEqual(d1["action"], "UDHAAR_ENTRY")
        self.assertEqual(d1["customer_name"], "Rahul")
        self.assertEqual(d1["amount"], 500.0)

        # Natural language order draft
        r2 = self.client.post(
            "/api/v1/interpret",
            json={"command": "2 packet amul milk aur 1 kg atta bhej do"},
        )
        self.assertEqual(r2.status_code, 200)
        d2 = r2.json()
        self.assertEqual(d2["action"], "CREATE_ORDER")
        self.assertGreaterEqual(len(d2["items"]), 2)

    def test_02_voice_transcribe_returns_503_when_unconfigured(self):
        with patch.dict(os.environ, {"STT_PROVIDER": "", "OPENAI_API_KEY": "", "STT_API_KEY": ""}, clear=False):
            r = self.client.post(
                "/api/v1/voice/transcribe",
                files={"file": ("voice.ogg", b"OggSfakeaudio", "audio/ogg")},
                data={"language": "hi"},
            )
            self.assertEqual(r.status_code, 503)
            self.assertIn("not configured", r.json()["detail"].lower())

    def test_03_voice_transcribe_blocks_ssrf_and_oversized_upload(self):
        # SSRF blocked for loopback & metadata endpoints
        for bad_url in [
            "http://127.0.0.1:8000/secret",
            "http://169.254.169.254/latest/meta-data/",
            "file:///etc/passwd",
        ]:
            r = self.client.post("/api/v1/voice/transcribe", json={"media_url": bad_url})
            self.assertEqual(r.status_code, 400, f"Expected 400 for {bad_url}, got {r.status_code}")

        # Oversized upload (> 8 MB) rejected with 413
        oversized = b"x" * (v1_multimodal.MAX_MEDIA_BYTES + 10)
        r_big = self.client.post(
            "/api/v1/voice/transcribe",
            files={"file": ("big.ogg", oversized, "audio/ogg")},
        )
        self.assertEqual(r_big.status_code, 413)

    def test_04_ocr_parse_bill_503_when_unconfigured_and_200_with_real_ocr(self):
        # Never 404; returns 503 when tesseract binary is unavailable
        with patch("shutil.which", return_value=None):
            r_unconf = self.client.post(
                "/api/v1/ocr/parse-bill",
                files={"file": ("bill.png", b"\x89PNG\r\n\x1a\nfakedata", "image/png")},
            )
            self.assertEqual(r_unconf.status_code, 503)

        # SSRF check on image_url
        r_ssrf = self.client.post(
            "/api/v1/ocr/parse-bill",
            json={"image_url": "http://127.0.0.1:2785/internal.png"},
        )
        self.assertEqual(r_ssrf.status_code, 400)

        # Real OCR path (with pytesseract.image_to_string returning actual bill text)
        sample_bill_text = (
            "SHREE BALAJI TRADERS\n"
            "TAX INVOICE NO: INV-42\n"
            "Tata Salt 1kg 5 x 28 = 140\n"
            "Maggi Noodles 10 x 14 = 140\n"
            "Grand Total: 280.00\n"
        )
        from PIL import Image

        buf = io.BytesIO()
        Image.new("RGB", (64, 64), color="white").save(buf, format="PNG")
        png_bytes = buf.getvalue()

        with patch("shutil.which", return_value="/usr/bin/tesseract"), patch(
            "pytesseract.image_to_string", return_value=sample_bill_text
        ):
            r_ok = self.client.post(
                "/api/v1/ocr/parse-bill",
                files={"file": ("bill.png", png_bytes, "image/png")},
            )
            self.assertEqual(r_ok.status_code, 200)
            data = r_ok.json()
            self.assertEqual(data["doc_type"], "purchase_invoice")
            self.assertEqual(data["total"], 280.0)
            self.assertEqual(len(data["items"]), 2)
            self.assertEqual(data["items"][0]["name"], "Tata Salt 1kg")

    def test_05_whatsapp_gateway_image_uses_real_ocr_not_hardcoded_3700(self):
        conn = sqlite3.connect(app_module.DB_PATH)
        conn.row_factory = sqlite3.Row
        try:
            # 1) Missing media_url -> explicit error reply, no hardcoded 3700
            res_err = dukaanmitra_platform.WhatsAppAiBotGateway.process_incoming_whatsapp_message(
                conn, "+919876543210", "", media_kind="image", media_url=None
            )
            self.assertEqual(res_err["status"], "error")
            self.assertNotIn("3,700", res_err["whatsapp_reply"])

            # 2) Valid image file -> extracts real OCR text/total, never hardcoded 3700
            from PIL import Image

            with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
                Image.new("RGB", (64, 64), color="white").save(tmp, format="PNG")
                tmp_path = tmp.name

            try:
                sample_ocr = (
                    "MAHALAXMI DAIRY\n"
                    "Amul Milk 500ml 4 x 27 = 108\n"
                    "Grand Total: 108.00\n"
                )
                with patch("shutil.which", return_value="/usr/bin/tesseract"), patch(
                    "pytesseract.image_to_string", return_value=sample_ocr
                ):
                    res_ok = dukaanmitra_platform.WhatsAppAiBotGateway.process_incoming_whatsapp_message(
                        conn, "+919876543210", "", media_kind="image", media_url=tmp_path
                    )
                    self.assertEqual(res_ok["status"], "proposal_created")
                    self.assertIn("108.00", res_ok["whatsapp_reply"])
                    self.assertIn("Amul Milk 500ml", res_ok["whatsapp_reply"])
                    self.assertNotIn("3,700", res_ok["whatsapp_reply"])
            finally:
                os.unlink(tmp_path)
        finally:
            conn.close()


if __name__ == "__main__":
    unittest.main()
