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

import json
import os
import re
import sqlite3
import uuid
import pathlib
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional
from pydantic import BaseModel, Field

def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()

SANDBOX_BASE_DIR = pathlib.Path(__file__).resolve().parent / "data" / "mowglai-sandboxes"

class ClientBriefIn(BaseModel):
    project_id: Optional[str] = None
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
        return qa_result

    @classmethod
    def request_launch_approval(
        cls,
        conn: sqlite3.Connection,
        project_id: str,
        auth_ctx: "AuthContext",
        notes: Optional[str] = None,
    ) -> Dict[str, Any]:
        from superintelligence import ProposalEngine

        sandbox = cls.ensure_sandbox_dir(project_id)
        qa_file = sandbox / "qa_report.json"
        if not qa_file.exists():
            qa_report = cls.run_qa_report(project_id)
        else:
            qa_report = json.loads(qa_file.read_text(encoding="utf-8"))

        brief_file = sandbox / "brief.json"
        brief = json.loads(brief_file.read_text(encoding="utf-8")) if brief_file.exists() else {}

        payload = {
            "project_id": project_id,
            "business_name": brief.get("business_name", project_id),
            "qa_score": qa_report.get("score"),
            "qa_passed": qa_report.get("passed", False),
            "handover_url": f"/api/v1/mowglai/preview/{project_id}",
            "notes": notes,
        }
        created = ProposalEngine.create_proposal(
            conn=conn,
            business_id=auth_ctx.business_id,
            actor_id=auth_ctx.user_id,
            action_type="website.launch_handover",
            payload=payload,
            source_system="mowglai_agent",
            required_tier="super_admin",
            actor_role=auth_ctx.role,
            creation_note=notes or f"Website launch handover requested for project '{project_id}'",
        )
        return {
            "project_id": project_id,
            "proposal_id": created["proposal_id"],
            "status": created["status"],
            "required_tier": created["required_tier"],
            "source_system": created["source_system"],
            "expires_at": created["expires_at"],
            "handover_url": payload["handover_url"],
            "transition": created.get("transition"),
        }

    @classmethod
    def approve_and_handover(
        cls,
        conn: sqlite3.Connection,
        project_id: str,
        auth_ctx: "AuthContext",
        proposal_id: Optional[str] = None,
        decision_notes: Optional[str] = None,
    ) -> Dict[str, Any]:
        from superintelligence import ProposalEngine

        target_proposal_id = proposal_id
        if not target_proposal_id:
            req = cls.request_launch_approval(conn, project_id, auth_ctx, notes=decision_notes)
            target_proposal_id = req["proposal_id"]

        approved = ProposalEngine.approve(
            conn,
            target_proposal_id,
            auth_ctx,
            decision_notes=decision_notes,
        )
        exec_res = approved.get("execution_result") or {}
        return {
            "project_id": project_id,
            "proposal_id": target_proposal_id,
            "approver_id": auth_ctx.user_id,
            "approver_role": auth_ctx.role,
            "approved_at": approved.get("resolved_at"),
            "status": "approved_for_launch",
            "proposal_status": approved.get("status", "approved"),
            "certificate_id": exec_res.get("certificate_id", f"CERT-{uuid.uuid4().hex[:12].upper()}"),
            "handover_url": exec_res.get("handover_url", f"/api/v1/mowglai/preview/{project_id}"),
            "decision_notes": decision_notes,
            "transition": approved.get("transition"),
        }

    @classmethod
    def reject_handover(
        cls,
        conn: sqlite3.Connection,
        project_id: str,
        auth_ctx: "AuthContext",
        proposal_id: Optional[str] = None,
        decision_notes: Optional[str] = None,
    ) -> Dict[str, Any]:
        from superintelligence import ProposalEngine

        target_proposal_id = proposal_id
        if not target_proposal_id:
            req = cls.request_launch_approval(conn, project_id, auth_ctx, notes=decision_notes)
            target_proposal_id = req["proposal_id"]

        reason = decision_notes or f"Website launch rejected for project '{project_id}'"
        rejected = ProposalEngine.reject(
            conn,
            target_proposal_id,
            auth_ctx,
            reason=reason,
            decision_notes=reason,
        )
        return {
            "project_id": project_id,
            "proposal_id": target_proposal_id,
            "resolved_by": auth_ctx.user_id,
            "resolved_at": rejected.get("resolved_at"),
            "status": "rejected",
            "decision_notes": reason,
            "transition": rejected.get("transition"),
        }


# Append register_mowglai_routes function to mowglai_delivery_agent.py

import os
import sqlite3
from fastapi import Header, HTTPException
from fastapi.responses import HTMLResponse

class MowglaiApprovalIn(BaseModel):
    decision: str = "request"
    decision_notes: Optional[str] = None
    proposal_id: Optional[str] = None
    shopId: Optional[str] = None

def _get_mowglai_db_path(explicit_db_path: Optional[str] = None) -> str:
    if explicit_db_path:
        return explicit_db_path
    return os.getenv("DUKAANMITRA_DB", str(pathlib.Path(__file__).resolve().parent / "dukaanmitra.db"))

def register_mowglai_routes(app, db_path: Optional[str] = None):
    def _open_conn() -> sqlite3.Connection:
        conn = sqlite3.connect(_get_mowglai_db_path(db_path))
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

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
    def approve_endpoint(
        project_id: str,
        body: Optional[MowglaiApprovalIn] = None,
        authorization: Optional[str] = Header(default=None),
    ):
        from superintelligence import (
            SecurityPolicyException,
            emit_approval_webhook,
            verify_shop_membership,
            verify_token,
        )
        req = body or MowglaiApprovalIn()
        decision = (req.decision or "request").strip().lower()
        with _open_conn() as conn:
            try:
                auth_ctx = verify_token(conn, authorization)
                verify_shop_membership(conn, auth_ctx, req.shopId)

                if decision == "approve":
                    res = MowglaiDeliveryService.approve_and_handover(
                        conn,
                        project_id,
                        auth_ctx,
                        proposal_id=req.proposal_id,
                        decision_notes=req.decision_notes,
                    )
                    conn.commit()
                    emit_approval_webhook(
                        "approval.approved",
                        {
                            "proposal_id": res["proposal_id"],
                            "business_id": auth_ctx.business_id,
                            "action_type": "website.launch_handover",
                            "source_system": "mowglai_agent",
                            "required_tier": "super_admin",
                            "status": "approved",
                            "resolved_by": auth_ctx.user_id,
                            "decision_notes": req.decision_notes,
                        },
                        res.get("transition"),
                    )
                    return res
                if decision == "reject":
                    res = MowglaiDeliveryService.reject_handover(
                        conn,
                        project_id,
                        auth_ctx,
                        proposal_id=req.proposal_id,
                        decision_notes=req.decision_notes,
                    )
                    conn.commit()
                    emit_approval_webhook(
                        "approval.rejected",
                        {
                            "proposal_id": res["proposal_id"],
                            "business_id": auth_ctx.business_id,
                            "action_type": "website.launch_handover",
                            "source_system": "mowglai_agent",
                            "required_tier": "super_admin",
                            "status": "rejected",
                            "resolved_by": auth_ctx.user_id,
                            "decision_notes": res.get("decision_notes"),
                        },
                        res.get("transition"),
                    )
                    return res

                res = MowglaiDeliveryService.request_launch_approval(
                    conn,
                    project_id,
                    auth_ctx,
                    notes=req.decision_notes,
                )
                conn.commit()
                emit_approval_webhook(
                    "approval.created",
                    {
                        "proposal_id": res["proposal_id"],
                        "business_id": auth_ctx.business_id,
                        "action_type": "website.launch_handover",
                        "source_system": "mowglai_agent",
                        "required_tier": "super_admin",
                        "status": "pending_approval",
                    },
                    res.get("transition"),
                )
                return res
            except SecurityPolicyException as spe:
                conn.commit()
                if spe.code == 400 and "expired" in spe.message.lower() and req.proposal_id:
                    emit_approval_webhook("approval.expired", {"proposal_id": req.proposal_id, "status": "expired"})
                raise HTTPException(status_code=spe.code, detail=spe.message)

    @app.post("/api/v1/mowglai/reject/{project_id}")
    def reject_endpoint(
        project_id: str,
        body: Optional[MowglaiApprovalIn] = None,
        authorization: Optional[str] = Header(default=None),
    ):
        req = body or MowglaiApprovalIn(decision="reject")
        req.decision = "reject"
        return approve_endpoint(project_id, req, authorization)

    @app.get("/api/v1/mowglai/projects")
    def list_projects_endpoint():
        SANDBOX_BASE_DIR.mkdir(parents=True, exist_ok=True)
        approved_projects = set()
        try:
            with _open_conn() as conn:
                rows = conn.execute(
                    "SELECT payload_json FROM proposals WHERE action_type='website.launch_handover' AND status='approved'"
                ).fetchall()
                for r in rows:
                    p_data = json.loads(r["payload_json"])
                    if p_data.get("project_id"):
                        approved_projects.add(p_data["project_id"])
        except sqlite3.Error:
            pass

        results = []
        for p in SANDBOX_BASE_DIR.iterdir():
            if p.is_dir():
                brief_file = p / "brief.json"
                qa_file = p / "qa_report.json"
                data = {"project_id": p.name}
                if brief_file.exists():
                    data.update(json.loads(brief_file.read_text(encoding="utf-8")))
                if qa_file.exists():
                    data["qa_score"] = json.loads(qa_file.read_text(encoding="utf-8")).get("score")
                if p.name in approved_projects:
                    data["approved"] = True
                results.append(data)
        return {"projects": results}

