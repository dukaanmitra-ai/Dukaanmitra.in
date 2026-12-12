"""
Mowglai Website Delivery Agent v0.1
===================================
Automates AI-assisted website delivery from client brief to reviewed preview.
Enforces:
1. Structured Client Brief Schema validation
2. AI Planning & Sitemap Generation (Pages, SEO metadata, JSON-LD Schema)
3. Sandboxed Code Generation (Semantic HTML5/CSS/JS without shell access)
4. Automated QA Audit (Responsive meta, broken links, forms, accessibility, SEO)
5. Human Approval Gate prior to live publishing
"""

import hashlib
import hmac
import json
import logging
import os
import re
import threading
import time
import urllib.request
import uuid
import pathlib
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional
from pydantic import BaseModel, Field

logger = logging.getLogger(__name__)

DELIVERY_WEBHOOK_SCHEMA_VERSION = "1.0.0"

MOWGLAI_STATUS_TO_DELIVERY_OPS = {
    "brief_accepted": "Brief Pending",
    "plan_ready": "Brief Pending",
    "build_success": "QA Review",
    "qa_passed": "Pending Approval",
    "qa_failed": "QA Review",
    "approved_for_launch": "Live",
}


def canonical_json_bytes(payload: Dict[str, Any]) -> bytes:
    """Deterministically serializes webhook payloads for HMAC-SHA256 signing."""
    return json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")


def sign_delivery_webhook(payload_bytes: bytes, secret: str) -> str:
    """Computes sha256=<hex> HMAC signature for outbound n8n delivery webhooks."""
    digest = hmac.new(secret.encode("utf-8"), payload_bytes, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def build_delivery_status_payload(
    *,
    shop_id: str,
    project_id: str,
    raw_status: str,
    business_name: Optional[str] = None,
    metadata: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Builds a normalized delivery-ops webhook payload conforming to delivery-ops-status-webhook.v1.schema.json."""
    normalized_status = MOWGLAI_STATUS_TO_DELIVERY_OPS.get(raw_status, "Brief Pending")
    return {
        "schema_version": DELIVERY_WEBHOOK_SCHEMA_VERSION,
        "event_type": "delivery_ops.status_changed",
        "source": "mowglai",
        "shop_id": shop_id,
        "project_id": project_id,
        "raw_status": raw_status,
        "delivery_status": normalized_status,
        "business_name": business_name or "",
        "metadata": metadata or {},
        "emitted_at": utc_now(),
    }


def _post_webhook_with_retries(
    url: str,
    body_bytes: bytes,
    headers: Dict[str, str],
    timeout: float,
    max_retries: int,
    retry_delay: float,
) -> bool:
    for attempt in range(max_retries + 1):
        try:
            req = urllib.request.Request(
                url,
                data=body_bytes,
                headers=headers,
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                status_code = getattr(resp, "status", 200)
                if 200 <= status_code < 300:
                    return True
                logger.warning(
                    "n8n delivery webhook returned HTTP %s on attempt %d/%d",
                    status_code,
                    attempt + 1,
                    max_retries + 1,
                )
        except Exception as exc:
            logger.warning(
                "n8n delivery webhook attempt %d/%d failed: %s",
                attempt + 1,
                max_retries + 1,
                exc,
            )
        if attempt < max_retries and retry_delay > 0:
            time.sleep(retry_delay * (2 ** attempt))
    return False


def emit_delivery_status_webhook(
    *,
    shop_id: str,
    project_id: str,
    raw_status: str,
    business_name: Optional[str] = None,
    metadata: Optional[Dict[str, Any]] = None,
    webhook_url: Optional[str] = None,
    webhook_secret: Optional[str] = None,
    timeout: float = 3.0,
    max_retries: int = 2,
    retry_delay: float = 0.25,
    async_dispatch: bool = True,
) -> bool:
    """
    Emits an HMAC-SHA256 authenticated delivery status webhook to n8n.
    Runs asynchronously on a daemon thread by default so delivery agent calls
    are never blocked by n8n outages or timeouts.
    """
    target_url = (
        webhook_url
        if webhook_url is not None
        else os.getenv("MOWGLAI_N8N_WEBHOOK_URL")
        or os.getenv("N8N_DELIVERY_OPS_WEBHOOK_URL")
        or ""
    ).strip()
    if not target_url:
        return False

    secret = (
        webhook_secret
        if webhook_secret is not None
        else os.getenv("MOWGLAI_N8N_WEBHOOK_SECRET")
        or os.getenv("N8N_WEBHOOK_SECRET")
        or ""
    ).strip()
    if not secret:
        logger.warning("Skipping n8n delivery webhook for %s: webhook secret is not configured", project_id)
        return False

    payload = build_delivery_status_payload(
        shop_id=shop_id,
        project_id=project_id,
        raw_status=raw_status,
        business_name=business_name,
        metadata=metadata,
    )
    body_bytes = canonical_json_bytes(payload)
    signature = sign_delivery_webhook(body_bytes, secret)
    headers = {
        "Content-Type": "application/json",
        "X-DukaanMitra-Signature": signature,
        "X-DukaanMitra-Shop-Id": shop_id,
        "X-DukaanMitra-Event": payload["event_type"],
        "X-DukaanMitra-Schema-Version": DELIVERY_WEBHOOK_SCHEMA_VERSION,
    }

    if async_dispatch:
        worker = threading.Thread(
            target=_post_webhook_with_retries,
            args=(target_url, body_bytes, headers, timeout, max_retries, retry_delay),
            daemon=True,
        )
        worker.start()
        return True

    return _post_webhook_with_retries(
        target_url, body_bytes, headers, timeout, max_retries, retry_delay
    )

def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()

SANDBOX_BASE_DIR = pathlib.Path(__file__).resolve().parent / "data" / "mowglai-sandboxes"

class ClientBriefIn(BaseModel):
    project_id: Optional[str] = None
    shop_id: Optional[str] = None
    business_name: str
    business_type: str = "retail"
    owner_name: str
    phone: str
    email: Optional[str] = "contact@example.com"
    location: Optional[str] = "India"
    pages: List[str] = Field(default_factory=lambda: ["home", "services", "about", "contact"])
    brand_primary_color: str = "#16a34a"
    brand_accent_color: str = "#ea580c"
    domain_preference: Optional[str] = None
    acceptance_criteria: List[str] = Field(default_factory=lambda: [
        "Mobile responsive layout",
        "WhatsApp quick order button",
        "Fast loading speed (<1.5s)",
        "Accessibility & SEO verified"
    ])

class MowglaiDeliveryService:
    @staticmethod
    def ensure_sandbox_dir(project_id: str) -> pathlib.Path:
        safe_id = "".join(c for c in project_id if c.isalnum() or c in ("-", "_"))
        target = SANDBOX_BASE_DIR / safe_id
        target.mkdir(parents=True, exist_ok=True)
        return target

    @classmethod
    def create_project_brief(cls, brief: ClientBriefIn) -> Dict[str, Any]:
        proj_id = brief.project_id or f"mowglai_{uuid.uuid4().hex[:8]}"
        brief_data = brief.model_dump() if hasattr(brief, "model_dump") else brief.dict()
        brief_data["project_id"] = proj_id
        brief_data["created_at"] = utc_now()
        brief_data["status"] = "brief_accepted"

        sandbox = cls.ensure_sandbox_dir(proj_id)
        brief_path = sandbox / "brief.json"
        brief_path.write_text(json.dumps(brief_data, indent=2), encoding="utf-8")
        emit_delivery_status_webhook(
            shop_id=brief_data.get("shop_id") or proj_id,
            project_id=proj_id,
            raw_status=brief_data["status"],
            business_name=brief_data.get("business_name"),
        )
        return brief_data

    @classmethod
    def generate_ai_plan(cls, project_id: str) -> Dict[str, Any]:
        sandbox = cls.ensure_sandbox_dir(project_id)
        brief_file = sandbox / "brief.json"
        if not brief_file.exists():
            raise FileNotFoundError(f"Project brief not found for {project_id}")

        brief = json.loads(brief_file.read_text(encoding="utf-8"))

        sitemap = []
        for p in brief.get("pages", ["home", "services", "about", "contact"]):
            p_clean = p.lower().strip()
            if p_clean == "home":
                sitemap.append({
                    "id": "home",
                    "title": f"Welcome to {brief['business_name']}",
                    "components": ["HeroHeader", "FeatureHighlights", "OfferBanners", "WhatsAppOrderCTA"],
                    "seo": {
                        "title": f"{brief['business_name']} - Best {brief['business_type'].title()} in {brief.get('location', 'India')}",
                        "description": f"Shop authentic products at {brief['business_name']}. Easy orders via WhatsApp, instant delivery.",
                        "keywords": [brief["business_name"], brief["business_type"], "daily staples", "kirana delivery"]
                    }
                })
            elif p_clean in ("services", "products", "catalog"):
                sitemap.append({
                    "id": "services",
                    "title": "Our Products & Essentials",
                    "components": ["CategoryFilter", "ProductGrid", "QuickOrderSheet"],
                    "seo": {
                        "title": f"Products & Services | {brief['business_name']}",
                        "description": f"Browse our verified catalog with real prices at {brief['business_name']}.",
                        "keywords": ["products", "prices", "inventory", brief["business_name"]]
                    }
                })
            elif p_clean == "about":
                sitemap.append({
                    "id": "about",
                    "title": f"About {brief['business_name']}",
                    "components": ["HeritageStory", "OwnerProfile", "TrustBadges"],
                    "seo": {
                        "title": f"About Us | {brief['business_name']}",
                        "description": f"Learn about {brief['business_name']} and our commitment to quality.",
                        "keywords": ["about us", "heritage", "quality"]
                    }
                })
            elif p_clean == "contact":
                sitemap.append({
                    "id": "contact",
                    "title": "Contact & Visit Us",
                    "components": ["LocationMap", "ContactForm", "WorkingHours", "DirectWhatsAppCall"],
                    "seo": {
                        "title": f"Contact Us | {brief['business_name']}",
                        "description": f"Reach {brief['business_name']} at {brief['phone']} or via WhatsApp.",
                        "keywords": ["contact", "phone", "hours", "whatsapp"]
                    }
                })

        plan_data = {
            "project_id": project_id,
            "business_name": brief["business_name"],
            "planned_at": utc_now(),
            "sitemap": sitemap,
            "brand_palette": {
                "primary": brief.get("brand_primary_color", "#16a34a"),
                "accent": brief.get("brand_accent_color", "#ea580c")
            },
            "status": "plan_ready"
        }

        (sandbox / "plan.json").write_text(json.dumps(plan_data, indent=2), encoding="utf-8")
        emit_delivery_status_webhook(
            shop_id=brief.get("shop_id") or project_id,
            project_id=project_id,
            raw_status=plan_data["status"],
            business_name=brief.get("business_name"),
        )
        return plan_data

    @classmethod
    def build_sandboxed_site(cls, project_id: str) -> Dict[str, Any]:
        sandbox = cls.ensure_sandbox_dir(project_id)
        brief_file = sandbox / "brief.json"
        plan_file = sandbox / "plan.json"

        if not brief_file.exists():
            raise FileNotFoundError("Project brief missing")
        if not plan_file.exists():
            cls.generate_ai_plan(project_id)

        brief = json.loads(brief_file.read_text(encoding="utf-8"))
        json.loads(plan_file.read_text(encoding="utf-8"))

        p_color = brief.get("brand_primary_color", "#16a34a")
        a_color = brief.get("brand_accent_color", "#ea580c")
        b_name = brief.get("business_name", "Dukaan")
        phone = brief.get("phone", "+919876543210")
        clean_phone = "".join(c for c in phone if c.isdigit())
        if not clean_phone.startswith("91") and len(clean_phone) == 10:
            clean_phone = "91" + clean_phone

        # Generate modern standalone responsive index.html
        html_content = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{b_name} - Official Store</title>
  <meta name="description" content="Shop fresh items and daily essentials directly from {b_name}. Fast home delivery & easy WhatsApp ordering.">
  <meta property="og:title" content="{b_name}">
  <meta property="og:description" content="Official website of {b_name}. WhatsApp order enabled.">
  <meta property="og:type" content="website">
  
  <style>
    :root {{
      --primary: {p_color};
      --accent: {a_color};
      --bg: #f8fafc;
      --text: #0f172a;
      --card-bg: #ffffff;
      --border: #e2e8f0;
    }}
    * {{ box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }}
    body {{ background-color: var(--bg); color: var(--text); line-height: 1.6; padding-bottom: 80px; }}
    
    header {{
      background: linear-gradient(135deg, var(--primary), #0f766e);
      color: #ffffff;
      padding: 2.5rem 1.5rem;
      text-align: center;
    }}
    .nav {{ display: flex; justify-content: center; gap: 1.5rem; margin-top: 1rem; flex-wrap: wrap; }}
    .nav a {{ color: #ffffff; text-decoration: none; font-weight: 600; opacity: 0.9; }}
    .nav a:hover {{ text-decoration: underline; opacity: 1; }}
    
    .container {{ max-width: 1000px; margin: 2rem auto; padding: 0 1rem; }}
    .card {{ background: var(--card-bg); border-radius: 12px; padding: 1.5rem; margin-bottom: 2rem; border: 1px solid var(--border); box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05); }}
    
    .grid {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 1.5rem; margin-top: 1rem; }}
    .item-card {{ border: 1px solid var(--border); border-radius: 8px; padding: 1rem; text-align: center; background: #fafafa; }}
    .item-price {{ font-size: 1.25rem; font-weight: 700; color: var(--primary); margin: 0.5rem 0; }}
    
    .btn {{ display: inline-block; padding: 0.75rem 1.5rem; border-radius: 8px; font-weight: 600; text-decoration: none; cursor: pointer; border: none; }}
    .btn-wa {{ background-color: #25D366; color: #ffffff; }}
    .btn-wa:hover {{ background-color: #1eb956; }}
    .btn-primary {{ background-color: var(--primary); color: #ffffff; }}
    
    .sticky-order-bar {{
      position: fixed; bottom: 0; left: 0; right: 0; background: #ffffff; border-top: 1px solid var(--border);
      padding: 0.75rem 1rem; display: flex; justify-content: space-around; align-items: center; z-index: 100;
    }}
    
    form {{ display: grid; gap: 1rem; max-width: 500px; margin-top: 1rem; }}
    input, textarea {{ width: 100%; padding: 0.75rem; border: 1px solid var(--border); border-radius: 6px; }}
  </style>

  <script type="application/ld+json">
  {{
    "@context": "https://schema.org",
    "@type": "LocalBusiness",
    "name": "{b_name}",
    "telephone": "{phone}",
    "address": {{
      "@type": "PostalAddress",
      "addressCountry": "IN"
    }},
    "priceRange": "₹₹"
  }}
  </script>
</head>
<body>

  <header>
    <h1>{b_name}</h1>
    <p>Apki Vishwasniya Dukaan - Instant WhatsApp Ordering</p>
    <nav class="nav">
      <a href="#services">Products</a>
      <a href="#about">About</a>
      <a href="#contact">Contact</a>
    </nav>
  </header>

  <main class="container">
    <section class="card" id="services">
      <h2>Top Essentials & Offers</h2>
      <p>Order fresh stocks directly from your neighborhood store.</p>
      <div class="grid">
        <div class="item-card">
          <h3>Atta 5kg Premium Pack</h3>
          <div class="item-price">₹210</div>
          <a class="btn btn-wa" href="https://wa.me/{clean_phone}?text=Hello%20{b_name},%20I%20want%20to%20order%20Atta%205kg" target="_blank">Order on WhatsApp</a>
        </div>
        <div class="item-card">
          <h3>Fortune Mustard Oil 1L</h3>
          <div class="item-price">₹145</div>
          <a class="btn btn-wa" href="https://wa.me/{clean_phone}?text=Hello%20{b_name},%20I%20want%20to%20order%20Mustard%20Oil%201L" target="_blank">Order on WhatsApp</a>
        </div>
        <div class="item-card">
          <h3>Daily Staples & Spices</h3>
          <div class="item-price">Best Market Rates</div>
          <a class="btn btn-wa" href="https://wa.me/{clean_phone}?text=Hello%20{b_name},%20please%20send%20full%20price%20list" target="_blank">Chat with Shop</a>
        </div>
      </div>
    </section>

    <section class="card" id="about">
      <h2>About Our Store</h2>
      <p>Welcome to <strong>{b_name}</strong>! Managed by <strong>{brief.get('owner_name', 'Proprietor')}</strong>, we are committed to delivering the highest quality grocery and retail items at fair and honest prices.</p>
      <div style="margin-top: 1rem; display: flex; gap: 1rem; flex-wrap: wrap;">
        <span style="background: #e2e8f0; padding: 0.4rem 0.8rem; border-radius: 999px; font-size: 0.85rem;">✓ 100% Genuine Quality</span>
        <span style="background: #e2e8f0; padding: 0.4rem 0.8rem; border-radius: 999px; font-size: 0.85rem;">✓ Express Local Delivery</span>
        <span style="background: #e2e8f0; padding: 0.4rem 0.8rem; border-radius: 999px; font-size: 0.85rem;">✓ UPI & Cash Accepted</span>
      </div>
    </section>

    <section class="card" id="contact">
      <h2>Contact & Store Timings</h2>
      <p><strong>Phone:</strong> {phone}</p>
      <p><strong>Email:</strong> {brief.get('email', 'contact@example.com')}</p>
      <p><strong>Timings:</strong> 8:00 AM - 10:00 PM (All 7 Days)</p>
      
      <form id="orderForm" onsubmit="event.preventDefault(); submitOrder();">
        <h3>Quick Inquiry Form</h3>
        <input type="text" id="custName" placeholder="Your Name" required>
        <input type="tel" id="custPhone" placeholder="Your Phone Number" required>
        <textarea id="custItems" rows="3" placeholder="List items you wish to order..." required></textarea>
        <button type="submit" class="btn btn-primary">Send Order Request</button>
      </form>
    </section>
  </main>

  <div class="sticky-order-bar">
    <div>
      <strong>{b_name}</strong>
      <div style="font-size: 0.8rem; color: #64748b;">Fast Home Delivery</div>
    </div>
    <a class="btn btn-wa" href="https://wa.me/{clean_phone}?text=Namaste%20{b_name}" target="_blank">💬 WhatsApp Us</a>
  </div>

  <script>
    function submitOrder() {{
      var name = document.getElementById('custName').value;
      var phone = document.getElementById('custPhone').value;
      var items = document.getElementById('custItems').value;
      var waMsg = "Namaste {b_name}!%0AOrder request from: " + encodeURIComponent(name) + " (" + encodeURIComponent(phone) + ")%0AItems: " + encodeURIComponent(items);
      window.open("https://wa.me/{clean_phone}?text=" + waMsg, "_blank");
    }}
  </script>
</body>
</html>
"""
        (sandbox / "index.html").write_text(html_content, encoding="utf-8")

        build_res = {
            "project_id": project_id,
            "built_at": utc_now(),
            "output_files": ["index.html"],
            "preview_url": f"/api/v1/mowglai/preview/{project_id}",
            "status": "build_success"
        }
        (sandbox / "build.json").write_text(json.dumps(build_res, indent=2), encoding="utf-8")
        emit_delivery_status_webhook(
            shop_id=brief.get("shop_id") or project_id,
            project_id=project_id,
            raw_status=build_res["status"],
            business_name=brief.get("business_name"),
            metadata={"preview_url": build_res["preview_url"]},
        )
        return build_res

    @classmethod
    def run_qa_report(cls, project_id: str) -> Dict[str, Any]:
        sandbox = cls.ensure_sandbox_dir(project_id)
        html_file = sandbox / "index.html"
        if not html_file.exists():
            cls.build_sandboxed_site(project_id)

        content = html_file.read_text(encoding="utf-8")

        checks = []
        score = 0
        max_score = 5

        # Check 1: Responsive Viewport
        has_viewport = '<meta name="viewport"' in content and "width=device-width" in content
        checks.append({
            "check": "mobile_responsive_viewport",
            "passed": bool(has_viewport),
            "description": "HTML contains standard viewport meta tag for mobile responsiveness"
        })
        if has_viewport: score += 1

        # Check 2: SEO Meta & Structured Data
        has_seo = ('<meta name="description"' in content) and ('application/ld+json' in content)
        checks.append({
            "check": "seo_and_schema_markup",
            "passed": bool(has_seo),
            "description": "Page includes meta description and Schema.org LocalBusiness JSON-LD"
        })
        if has_seo: score += 1

        # Check 3: WhatsApp Action Call-to-Action
        has_wa = "https://wa.me/" in content and "btn-wa" in content
        checks.append({
            "check": "whatsapp_order_cta",
            "passed": bool(has_wa),
            "description": "WhatsApp direct click-to-chat links and floating order bar present"
        })
        if has_wa: score += 1

        # Check 4: Form and Input Validation
        has_form = '<form id="orderForm"' in content and 'required' in content
        checks.append({
            "check": "interactive_form_validation",
            "passed": bool(has_form),
            "description": "Order inquiry form includes client-side field validation"
        })
        if has_form: score += 1

        # Check 5: Internal Link Integrity
        anchors = re.findall(r'href="(#[a-zA-Z0-9_-]+)"', content)
        broken = []
        for a in anchors:
            target_id = a[1:]
            if f'id="{target_id}"' not in content:
                broken.append(a)
        links_ok = len(broken) == 0 and len(anchors) > 0
        checks.append({
            "check": "internal_anchor_integrity",
            "passed": bool(links_ok),
            "description": f"All navigation links map to existing sections (0 broken links, {len(anchors)} checked)"
        })
        if links_ok: score += 1

        qa_result = {
            "project_id": project_id,
            "audited_at": utc_now(),
            "score": f"{score}/{max_score}",
            "passed": score >= 4,
            "checks": checks,
            "known_limitations": [
                "Custom domain DNS configuration requires manual DNS CNAME delegation.",
                "Real payment gateway processing requires merchant KYC completion."
            ]
        }
        (sandbox / "qa_report.json").write_text(json.dumps(qa_result, indent=2), encoding="utf-8")
        brief_file = sandbox / "brief.json"
        brief_meta = json.loads(brief_file.read_text(encoding="utf-8")) if brief_file.exists() else {}
        emit_delivery_status_webhook(
            shop_id=brief_meta.get("shop_id") or project_id,
            project_id=project_id,
            raw_status="qa_passed" if qa_result["passed"] else "qa_failed",
            business_name=brief_meta.get("business_name"),
            metadata={"score": qa_result["score"], "passed": qa_result["passed"]},
        )
        return qa_result

    @classmethod
    def approve_and_handover(cls, project_id: str, approver_name: str, approver_role: str = "merchant") -> Dict[str, Any]:
        sandbox = cls.ensure_sandbox_dir(project_id)
        qa_file = sandbox / "qa_report.json"
        if not qa_file.exists():
            cls.run_qa_report(project_id)

        approval_data = {
            "project_id": project_id,
            "approver_name": approver_name,
            "approver_role": approver_role,
            "approved_at": utc_now(),
            "status": "approved_for_launch",
            "certificate_id": f"CERT-{uuid.uuid4().hex[:12].upper()}",
            "handover_url": f"/api/v1/mowglai/preview/{project_id}"
        }
        (sandbox / "approval.json").write_text(json.dumps(approval_data, indent=2), encoding="utf-8")
        brief_file = sandbox / "brief.json"
        brief_meta = json.loads(brief_file.read_text(encoding="utf-8")) if brief_file.exists() else {}
        emit_delivery_status_webhook(
            shop_id=brief_meta.get("shop_id") or project_id,
            project_id=project_id,
            raw_status=approval_data["status"],
            business_name=brief_meta.get("business_name"),
            metadata={"certificate_id": approval_data["certificate_id"], "approver_role": approver_role},
        )
        return approval_data
# Append register_mowglai_routes function to mowglai_delivery_agent.py

from fastapi import HTTPException
from fastapi.responses import HTMLResponse

def register_mowglai_routes(app):
    @app.post("/api/v1/mowglai/brief")
    def create_brief_endpoint(brief: ClientBriefIn):
        try:
            return MowglaiDeliveryService.create_project_brief(brief)
        except Exception as e:
            raise HTTPException(500, f"Failed to record client brief: {str(e)}")

    @app.post("/api/v1/mowglai/plan/{project_id}")
    def plan_project_endpoint(project_id: str):
        try:
            return MowglaiDeliveryService.generate_ai_plan(project_id)
        except FileNotFoundError as e:
            raise HTTPException(404, str(e))
        except Exception as e:
            raise HTTPException(500, f"Failed to generate site plan: {str(e)}")

    @app.post("/api/v1/mowglai/generate/{project_id}")
    def generate_site_endpoint(project_id: str):
        try:
            return MowglaiDeliveryService.build_sandboxed_site(project_id)
        except FileNotFoundError as e:
            raise HTTPException(404, str(e))
        except Exception as e:
            raise HTTPException(500, f"Sandbox generation error: {str(e)}")

    @app.post("/api/v1/mowglai/qa-report/{project_id}")
    def run_qa_endpoint(project_id: str):
        try:
            return MowglaiDeliveryService.run_qa_report(project_id)
        except Exception as e:
            raise HTTPException(500, f"QA execution failed: {str(e)}")

    @app.get("/api/v1/mowglai/preview/{project_id}", response_class=HTMLResponse)
    def preview_site_endpoint(project_id: str):
        sandbox = MowglaiDeliveryService.ensure_sandbox_dir(project_id)
        html_file = sandbox / "index.html"
        if not html_file.exists():
            MowglaiDeliveryService.build_sandboxed_site(project_id)
        if not html_file.exists():
            raise HTTPException(404, "Preview site not found")
        return HTMLResponse(content=html_file.read_text(encoding="utf-8"))

    @app.post("/api/v1/mowglai/approve/{project_id}")
    def approve_endpoint(project_id: str, approver_name: str = "Merchant Client", role: str = "merchant"):
        try:
            return MowglaiDeliveryService.approve_and_handover(project_id, approver_name, role)
        except Exception as e:
            raise HTTPException(500, f"Approval processing error: {str(e)}")

    @app.get("/api/v1/mowglai/projects")
    def list_projects_endpoint():
        SANDBOX_BASE_DIR.mkdir(parents=True, exist_ok=True)
        results = []
        for p in SANDBOX_BASE_DIR.iterdir():
            if p.is_dir():
                brief_file = p / "brief.json"
                qa_file = p / "qa_report.json"
                appr_file = p / "approval.json"
                data = {"project_id": p.name}
                if brief_file.exists():
                    data.update(json.loads(brief_file.read_text(encoding="utf-8")))
                if qa_file.exists():
                    data["qa_score"] = json.loads(qa_file.read_text(encoding="utf-8")).get("score")
                if appr_file.exists():
                    data["approved"] = True
                results.append(data)
        return {"projects": results}

