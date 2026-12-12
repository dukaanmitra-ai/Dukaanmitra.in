"""
DukaanMitra AI Engineering — Core Brain PoC & Multi-Phase Engine
Implements:
- Phase 1: Core Brain Logic, Products (Maal), Customers (Grahak), SalesLog (Bikri) schema,
           Customer Frequency Analyzer ("Sharma ji har 20 din me aate hain"),
           Inactive / Churn Detector ("Gupta ji pichle 40 din se nahi aaye"),
           Hinglish AI Prompt & Offer Generator, Synthetic 3-Month Kirana Sales Data testing.
- Phase 2: MVP Features: CSV/Excel Importer (Vyapar/Khatabook), Magic Button ("Aaj ki AI Insights"),
           Manual WhatsApp redirect (wa.me) links.
- Phase 3: MLP Features: Voice Bookkeeping ("Mishra ji ne 5kg daal udhaar li"),
           Auto-Pilot WhatsApp Marketing via OpenWA (Port 2785),
           Supplier Mandi Rate Arbitrage Analyzer.
- Phase 4: MMP Features: Subscription Tiers (Free, Silver ₹299/mo, Gold ₹599/mo) and Governance.
"""

import asyncio
import os
import io
import csv
import json
import uuid
import re
import hmac
import hashlib
import time
import urllib.parse
import sqlite3
import httpx
from collections import deque
from datetime import date, datetime, timezone, timedelta
from typing import Optional, List, Dict, Any, Tuple
from fastapi import APIRouter, FastAPI, Request, HTTPException, UploadFile, File, Depends
from pydantic import BaseModel, ConfigDict, Field
from superintelligence import AuthContext, require_auth, require_shop_member, verify_shop_membership_or_403
from shared_runtime import open_db, utc_now as now_iso

from extensions import init_extended_db
from hinglish_parser import parse_hinglish_command
from superintelligence import (
    Guardrails,
    ProposalEngine,
    SecurityPolicyException,
    SharedAIBrain,
    init_superintelligence_db,
)

# ==============================================================================
# 1. DATABASE SCHEMA & INITIALIZATION
# ==============================================================================

def init_core_brain_db(db_path: str):
    """Initializes tables required for the Core Brain and all roadmap phases."""
    init_superintelligence_db(db_path)
    init_extended_db(db_path)
    conn = open_db(db_path)
    with conn:
        conn.executescript("""
        -- Covering index for CoreBrainEngine.calculate_customer_frequencies
        CREATE INDEX IF NOT EXISTS idx_cb_sales_freq_cover ON sales(business_id, sale_date, customer_name, customer_phone, items_json, created_at);

        -- Supplier Benchmark Rates (Mandi & Wholesale Comparison)
        CREATE TABLE IF NOT EXISTS supplier_benchmarks(
            id TEXT PRIMARY KEY,
            item_name TEXT NOT NULL UNIQUE,
            category TEXT NOT NULL,
            mandi_rate REAL NOT NULL,
            distributor_rate REAL NOT NULL,
            unit TEXT NOT NULL DEFAULT 'kg',
            updated_at TEXT NOT NULL
        );

        -- Shop Subscriptions (Phase 4 Monetization)
        CREATE TABLE IF NOT EXISTS shop_subscriptions(
            business_id TEXT PRIMARY KEY,
            plan_tier TEXT NOT NULL DEFAULT 'free', -- 'free', 'basic', 'pro', 'enterprise' (legacy: 'silver_299', 'gold_599')
            status TEXT NOT NULL DEFAULT 'active',
            monthly_fee REAL NOT NULL DEFAULT 0.0,
            features_json TEXT NOT NULL DEFAULT '[]',
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL,
            FOREIGN KEY(business_id) REFERENCES businesses(id)
        );

        -- Verified Subscription Payments (Required before activating paid tiers)
        CREATE TABLE IF NOT EXISTS subscription_payments(
            id TEXT PRIMARY KEY,
            business_id TEXT NOT NULL,
            plan_tier TEXT NOT NULL,
            order_id TEXT NOT NULL,
            payment_id TEXT NOT NULL UNIQUE,
            amount REAL NOT NULL,
            status TEXT NOT NULL DEFAULT 'verified',
            verified_at TEXT NOT NULL,
            FOREIGN KEY(business_id) REFERENCES businesses(id)
        );
        CREATE INDEX IF NOT EXISTS idx_sub_payments_biz ON subscription_payments(business_id, plan_tier, status);

        -- Subscription Sync Cache Metadata (TTL tracking without altering shop_subscriptions columns)
        CREATE TABLE IF NOT EXISTS shop_subscription_sync_meta(
            business_id TEXT PRIMARY KEY,
            synced_at TEXT NOT NULL
        );

        -- Append-only Subscription Events Audit Log
        CREATE TABLE IF NOT EXISTS subscription_events(
            id TEXT PRIMARY KEY,
            business_id TEXT NOT NULL,
            previous_tier TEXT,
            new_tier TEXT NOT NULL,
            previous_monthly_fee REAL NOT NULL DEFAULT 0.0,
            new_monthly_fee REAL NOT NULL DEFAULT 0.0,
            event_type TEXT NOT NULL, -- 'upgrade', 'downgrade', 'renewal', 'cancellation', 'initial'
            ledger_entry_id TEXT,
            payment_reference TEXT,
            verified INTEGER NOT NULL DEFAULT 0,
            actor_id TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY(business_id) REFERENCES businesses(id),
            FOREIGN KEY(ledger_entry_id) REFERENCES ledger_entries(id)
        );
        CREATE INDEX IF NOT EXISTS idx_sub_events_biz ON subscription_events(business_id, created_at);

        -- Append-only Daily MRR Snapshots (reconciled per business per UTC day)
        CREATE TABLE IF NOT EXISTS mrr_daily_snapshots(
            id TEXT PRIMARY KEY,
            business_id TEXT NOT NULL,
            snapshot_date TEXT NOT NULL, -- YYYY-MM-DD (UTC)
            mrr REAL NOT NULL DEFAULT 0.0,
            active_plan_count INTEGER NOT NULL DEFAULT 0,
            plan_tier TEXT NOT NULL DEFAULT 'free',
            reconciled_ledger_total REAL NOT NULL DEFAULT 0.0,
            reconciled_sales_total REAL NOT NULL DEFAULT 0.0,
            reconciliation_status TEXT NOT NULL DEFAULT 'reconciled',
            created_at TEXT NOT NULL,
            UNIQUE(business_id, snapshot_date),
            FOREIGN KEY(business_id) REFERENCES businesses(id)
        );
        CREATE INDEX IF NOT EXISTS idx_mrr_snapshots_biz_date ON mrr_daily_snapshots(business_id, snapshot_date);
        """)
        # Seed default Mandi benchmarks if empty
        cur = conn.cursor()
        cur.execute("SELECT COUNT(*) FROM supplier_benchmarks")
        if cur.fetchone()[0] == 0:
            benchmarks = [
                (str(uuid.uuid4()), "Aashirvaad Aata 10kg", "Groceries", 360.0, 385.0, "bag", now_iso()),
                (str(uuid.uuid4()), "Fortune Kachi Ghani Mustard Oil 1L", "Edible Oil", 132.0, 142.0, "pouch", now_iso()),
                (str(uuid.uuid4()), "Tata Namak 1kg", "Salt", 22.0, 26.0, "pkt", now_iso()),
                (str(uuid.uuid4()), "Toor Dal (Arhar) Premium", "Pulses", 145.0, 160.0, "kg", now_iso()),
                (str(uuid.uuid4()), "India Gate Basmati Rice 5kg", "Rice", 420.0, 460.0, "bag", now_iso()),
                (str(uuid.uuid4()), "Sugar (Chini) M-30", "Sugar", 38.0, 41.5, "kg", now_iso()),
                (str(uuid.uuid4()), "Surf Excel Easy Wash 1kg", "Detergent", 125.0, 138.0, "pkt", now_iso()),
            ]
            cur.executemany("INSERT INTO supplier_benchmarks VALUES(?,?,?,?,?,?,?)", benchmarks)
    conn.close()


# ==============================================================================
# 2. PHASE 1: THE CORE BRAIN ANALYTICS & PROMPT ENGINE
# ==============================================================================

class CoreBrainEngine:
    """
    Algorithmic intelligence engine tailored for Bharat's retail Kirana operations.
    Translates raw sales receipts into actionable customer frequency profiles,
    identifies churn risks, flags low stock, and drafts culturally natural Hinglish copy.
    """

    @staticmethod
    def calculate_customer_frequencies(
        conn: sqlite3.Connection,
        business_id: str,
        lookback_days: Optional[int] = 180
    ) -> List[Dict[str, Any]]:
        """
        Analyzes the canonical `sales` table to determine the purchasing frequency for each customer.
        Calculates:
        - Total visits
        - Average interval between visits in days
        - Most purchased items
        - Last purchase date
        - Natural language description (e.g. 'Sharma ji har 20 din me aata lete hain')
        """
        if lookback_days is not None:
            cutoff_date = (datetime.now(timezone.utc) - timedelta(days=lookback_days)).strftime("%Y-%m-%d")
            rows = conn.execute(
                """
                SELECT customer_name, customer_phone, items_json, sale_date
                FROM sales
                WHERE business_id=? AND sale_date >= ?
                UNION ALL
                SELECT customer_name, customer_phone, items_json, substr(created_at, 1, 10) AS sale_date
                FROM sales
                WHERE business_id=? AND sale_date IS NULL AND substr(created_at, 1, 10) >= ?
                """,
                (business_id, cutoff_date, business_id, cutoff_date)
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT
                    customer_name,
                    customer_phone,
                    items_json,
                    COALESCE(sale_date, substr(created_at, 1, 10)) AS sale_date
                FROM sales
                WHERE business_id=?
                """,
                (business_id,)
            ).fetchall()

        if not rows:
            return []

        # Group sales by customer while parsing each distinct YYYY-MM-DD date once
        parsed_dates: Dict[str, Optional[date]] = {}
        customer_data: Dict[str, Dict[str, Any]] = {}

        for r in rows:
            cname = (r["customer_name"] or "").strip()
            if not cname:
                continue

            date_str = r["sale_date"][:10]  # YYYY-MM-DD
            if date_str in parsed_dates:
                parsed_dt = parsed_dates[date_str]
            else:
                try:
                    parsed_dt = date.fromisoformat(date_str)
                except ValueError:
                    parsed_dt = None
                parsed_dates[date_str] = parsed_dt

            entry = customer_data.get(cname)
            if entry is None:
                entry = {
                    "dates": set(),
                    "item_counts": {},
                    "phone": r["customer_phone"] or "",
                    "raw_last_date": date_str,
                }
                customer_data[cname] = entry
            elif date_str >= entry["raw_last_date"]:
                entry["raw_last_date"] = date_str
                entry["phone"] = r["customer_phone"] or ""

            if parsed_dt is not None:
                entry["dates"].add(parsed_dt)

            item_counts = entry["item_counts"]
            for it in json.loads(r["items_json"] or "[]"):
                it_name = it.get("name") or it.get("item") or "Kirana Item"
                item_counts[it_name] = item_counts.get(it_name, 0) + int(it.get("quantity", 1))

        results = []
        for name, entry in customer_data.items():
            dates = sorted(entry["dates"])
            visit_count = len(dates)
            item_counts = entry["item_counts"]
            phone = entry["phone"]

            # Calculate average interval
            if visit_count > 1:
                intervals = [(dates[i] - dates[i-1]).days for i in range(1, len(dates))]
                avg_interval = round(sum(intervals) / len(intervals), 1)
            else:
                avg_interval = 30.0  # Default assumption for single-visit buyers

            # Top item
            top_item = max(item_counts.items(), key=lambda x: x[1])[0] if item_counts else "Kirana Samaagri"

            # Natural language frequency label
            if avg_interval <= 9:
                freq_desc = f"{name} lagbhag har hafte (har {int(avg_interval)} din me) aate hain"
            elif 10 <= avg_interval <= 25:
                freq_desc = f"{name} har {int(avg_interval)} din me {top_item} lete hain"
            else:
                freq_desc = f"{name} mahine me ek baar (har {int(avg_interval)} din me) rashan lete hain"

            last_date_str = dates[-1].isoformat() if dates else entry["raw_last_date"]

            results.append({
                "customer_name": name,
                "phone": phone,
                "total_visits": visit_count,
                "avg_interval_days": avg_interval,
                "top_item": top_item,
                "frequency_summary": freq_desc,
                "last_visit_date": last_date_str
            })

        return results

    @staticmethod
    def detect_missed_customers(
        customer_profiles: List[Dict[str, Any]],
        reference_date: Optional[datetime] = None
    ) -> List[Dict[str, Any]]:
        """
        Identifies inactive or churn-risk customers based on their expected cycle.
        E.g. If Sharma ji usually visits every 20 days and 40 days have passed without a visit.
        """
        ref = reference_date or datetime.now(timezone.utc)
        ref_date = ref.date() if isinstance(ref, datetime) else ref
        parsed_dates: Dict[str, Optional[date]] = {}
        missed = []

        for p in customer_profiles:
            last_str = p.get("last_visit_date")
            if not isinstance(last_str, str):
                continue
            if last_str in parsed_dates:
                last_date = parsed_dates[last_str]
            else:
                try:
                    last_date = date.fromisoformat(last_str)
                except ValueError:
                    last_date = None
                parsed_dates[last_str] = last_date

            if last_date is None:
                continue

            days_inactive = (ref_date - last_date).days
            avg_cycle = p["avg_interval_days"]

            # If inactive for >= 1.5x of usual cycle OR > 35 days
            is_missed = (days_inactive >= avg_cycle * 1.4 and days_inactive >= 14) or (days_inactive >= 35)

            if is_missed:
                urgency = "CRITICAL" if days_inactive >= avg_cycle * 2.0 else "WARNING"
                missed.append({
                    "customer_name": p["customer_name"],
                    "phone": p["phone"],
                    "usual_cycle_days": avg_cycle,
                    "days_inactive": days_inactive,
                    "last_visit_date": p["last_visit_date"],
                    "top_item": p["top_item"],
                    "urgency": urgency,
                    "insight": f"{p['customer_name']} pichle {days_inactive} din se nahi aaye (Unka regular cycle har {int(avg_cycle)} din ka hai)."
                })

        # Sort by most inactive
        missed.sort(key=lambda x: x["days_inactive"], reverse=True)
        return missed

    @staticmethod
    def detect_urgent_reorders(
        conn: sqlite3.Connection,
        business_id: str,
        products: Optional[List[Any]] = None
    ) -> List[Dict[str, Any]]:
        """
        Scans products inventory for items that have breached reorder thresholds.
        """
        if products is None:
            rows = conn.execute(
                """
                SELECT id, name, category, unit, quantity, reorder_level, cost_price, selling_price
                FROM products
                WHERE business_id=? AND quantity <= reorder_level
                ORDER BY (quantity / CASE WHEN reorder_level=0 THEN 1 ELSE reorder_level END) ASC
                """,
                (business_id,)
            ).fetchall()
        else:
            rows = [r for r in products if r["quantity"] <= r["reorder_level"]]
            rows.sort(key=lambda r: r["quantity"] / (1 if r["reorder_level"] == 0 else r["reorder_level"]))

        reorders = []
        for r in rows:
            qty = r["quantity"]
            ro = r["reorder_level"]
            urgency = "OUT_OF_STOCK" if qty <= 0 else ("CRITICAL" if qty <= (ro * 0.5) else "LOW_STOCK")
            reorders.append({
                "product_id": r["id"],
                "name": r["name"],
                "category": r["category"] or "General",
                "current_stock": qty,
                "reorder_level": ro,
                "unit": r["unit"],
                "cost_price": r["cost_price"],
                "selling_price": r["selling_price"],
                "urgency": urgency,
                "recommended_order_qty": max(ro * 3 - qty, 10.0)
            })

        return reorders

    @staticmethod
    def generate_ready_offers(
        missed_customers: List[Dict[str, Any]],
        shop_name: str = "DukaanMitra Kirana Store"
    ) -> List[Dict[str, Any]]:
        """
        Drafts hyper-personalized, culturally resonant Hinglish marketing messages
        with direct 1-tap WhatsApp redirect URLs.
        """
        offers = []
        for c in missed_customers:
            name = c["customer_name"]
            item = c["top_item"]
            phone = re.sub(r"\D", "", c.get("phone") or "")

            # Personalized friendly greeting
            message = (
                f"Namaste {name}! 🙏\n\n"
                f"{shop_name} se yaad kiya! Kafi din ho gaye aap dukaan par nahi aaye. "
                f"Aapka pasandeeda {item} aur taaza kirana ka naya stock aa gaya hai.\n\n"
                f"🎁 *Special Offer:* Is hafte order karne par aapko milegi special discount aur *Free Home Delivery*!\n\n"
                f"Abhi reply karke apna rashan book karein ya visit karein."
            )

            # Generate WhatsApp direct link
            encoded_text = urllib.parse.quote(message)
            phone_with_cc = f"91{phone}" if len(phone) == 10 else phone
            wa_link = f"https://wa.me/{phone_with_cc}?text={encoded_text}" if phone else ""

            offers.append({
                "customer_name": name,
                "phone": c.get("phone", ""),
                "target_item": item,
                "days_inactive": c["days_inactive"],
                "message_text": message,
                "whatsapp_redirect_url": wa_link,
                "copy_draft": message
            })

        return offers


# ==============================================================================
# 3. PHASE 2: CSV / EXCEL UPLOAD PARSER & MAGIC BUTTON AGGREGATOR
# ==============================================================================

class CsvImporter:
    """
    Ingests CSV / spreadsheet exports from Vyapar, Khatabook, or legacy POS.
    Maps columns flexibly:
    - Customer: Customer, Name, Grahak, Party Name
    - Phone: Phone, Mobile, Contact
    - Item: Product, Item, Item Name, Maal, Description
    - Quantity: Qty, Quantity, Matra
    - Amount: Amount, Total, Price, Value, Bikri
    - Date: Date, Bill Date, Tarikh
    """
    @staticmethod
    def parse_and_ingest(conn: sqlite3.Connection, business_id: str, csv_content: str) -> Dict[str, Any]:
        reader = csv.reader(io.StringIO(csv_content.strip()))
        rows = list(reader)
        if not rows or len(rows) < 2:
            raise ValueError("CSV must contain a header row and at least one data row")

        headers = [h.strip().lower() for h in rows[0]]

        def find_col(*aliases):
            for a in aliases:
                for idx, h in enumerate(headers):
                    if a in h:
                        return idx
            return None

        c_idx = find_col("customer", "party", "grahak", "name")
        p_idx = find_col("phone", "mobile", "contact")
        i_idx = find_col("item", "product", "maal", "description")
        q_idx = find_col("qty", "quantity", "matra")
        a_idx = find_col("amount", "total", "price", "bikri")
        d_idx = find_col("date", "tarikh", "created")
        m_idx = find_col("mode", "payment", "type")

        inserted_sales = 0
        inserted_customers = 0
        inserted_products = 0

        # Cache existing customers & products
        existing_cust = {r["name"].lower(): r["id"] for r in conn.execute("SELECT id, name FROM customers WHERE business_id=?", (business_id,)).fetchall()}
        existing_prod = {r["name"].lower(): r["id"] for r in conn.execute("SELECT id, name FROM products WHERE business_id=?", (business_id,)).fetchall()}

        now_ts = now_iso()

        for row in rows[1:]:
            if not row or not any(row):
                continue

            cust_name = row[c_idx].strip() if c_idx is not None and c_idx < len(row) else "Walk-in Grahak"
            phone = row[p_idx].strip() if p_idx is not None and p_idx < len(row) else ""
            item_name = row[i_idx].strip() if i_idx is not None and i_idx < len(row) else "General Kirana"
            
            try:
                qty = float(row[q_idx].strip()) if q_idx is not None and q_idx < len(row) and row[q_idx].strip() else 1.0
            except ValueError:
                qty = 1.0

            try:
                amount = float(re.sub(r"[^\d.]", "", row[a_idx].strip())) if a_idx is not None and a_idx < len(row) and row[a_idx].strip() else 100.0
            except ValueError:
                amount = 100.0

            date_str = row[d_idx].strip() if d_idx is not None and d_idx < len(row) and row[d_idx].strip() else now_ts[:10]
            # Normalise date format YYYY-MM-DD
            if "/" in date_str:
                parts = date_str.split("/")
                if len(parts) == 3:
                    if len(parts[2]) == 4: # DD/MM/YYYY
                        date_str = f"{parts[2]}-{parts[1].zfill(2)}-{parts[0].zfill(2)}"

            pay_mode = row[m_idx].strip().lower() if m_idx is not None and m_idx < len(row) and row[m_idx].strip() else "cash"
            if "udhaar" in pay_mode or "credit" in pay_mode:
                pay_mode = "udhaar"
            elif "upi" in pay_mode or "online" in pay_mode:
                pay_mode = "upi"
            else:
                pay_mode = "cash"

            # Auto-create Customer if missing
            cust_id = existing_cust.get(cust_name.lower())
            if not cust_id and cust_name != "Walk-in Grahak":
                cust_id = "cst_" + str(uuid.uuid4())
                conn.execute(
                    "INSERT INTO customers (id, business_id, name, phone, current_balance, created_at, updated_at) VALUES(?,?,?,?,?,?,?)",
                    (cust_id, business_id, cust_name, phone, 0.0, now_ts, now_ts)
                )
                existing_cust[cust_name.lower()] = cust_id
                inserted_customers += 1

            # Auto-create Product if missing
            prod_id = existing_prod.get(item_name.lower())
            if not prod_id:
                prod_id = "prd_" + str(uuid.uuid4())
                conn.execute(
                    """
                    INSERT INTO products (id, business_id, name, sku, category, unit, quantity, reorder_level, cost_price, selling_price, created_at, updated_at)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
                    """,
                    (prod_id, business_id, item_name, None, "Kirana", "pcs", 50.0, 10.0, round(amount * 0.85, 2), amount, now_ts, now_ts)
                )
                existing_prod[item_name.lower()] = prod_id
                inserted_products += 1

            # Insert into canonical sales table
            items_payload = [{"name": item_name, "quantity": qty, "price": amount}]
            sale_id = "sal_" + str(uuid.uuid4())
            conn.execute(
                """
                INSERT INTO sales (
                    id, business_id, idempotency_key, customer_id, customer_name, customer_phone,
                    items_json, total_amount, payment_mode, status, sale_date, source, notes, created_at
                )
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    sale_id,
                    business_id,
                    f"csv_{sale_id}",
                    cust_id,
                    cust_name,
                    phone,
                    json.dumps(items_payload, ensure_ascii=False),
                    amount,
                    pay_mode,
                    "completed",
                    date_str,
                    "csv",
                    "CSV import",
                    now_ts,
                ),
            )
            inserted_sales += 1

        return {
            "status": "success",
            "inserted_sales": inserted_sales,
            "new_customers_created": inserted_customers,
            "new_products_created": inserted_products
        }


# ==============================================================================
# 4. PHASE 3: VOICE BOOKKEEPING & SUPPLIER RATE ARBITRAGE
# ==============================================================================

class VoiceBookkeepingParser:
    """
    Parses natural Hindi and Hinglish voice bookkeeping inputs via the unified
    Hinglish parser and routes all ledger/sale mutations through ProposalEngine
    (Level 3 Maker-Checker) with zero direct SQL ledger writes.
    """
    @staticmethod
    def parse_speech_command(
        conn: sqlite3.Connection,
        business_id: str,
        voice_text: str,
        actor_id: str = "voice_agent",
    ) -> Dict[str, Any]:
        text = (voice_text or "").strip()
        now_ts = now_iso()

        # Reject unknown business_id instead of inserting placeholder rows
        biz = conn.execute("SELECT id FROM businesses WHERE id=?", (business_id,)).fetchone()
        if not biz:
            return {
                "status": "error",
                "type": "business_not_found",
                "action": "business_not_found",
                "error": "business_not_found",
                "message": f"Business '{business_id}' not found.",
                "reply": f"Business '{business_id}' records mein nahi mila.",
            }

        # Enforce AI safety guardrails on all voice inputs
        Guardrails.check_prompt_injection(text)
        if Guardrails.check_ambiguous_amount(text):
            msg = "Kripya nishchit rashi (exact amount) batayein. Udhaaran: 'Mishra ji ne 500 rupaye udhaar li'."
            return {
                "type": "clarification_needed",
                "action": "clarification_needed",
                "requires_clarification": True,
                "reason": "ambiguous_amount",
                "message": msg,
                "reply": msg,
            }

        parsed = parse_hinglish_command(text)

        if parsed.intent in ("ledger_credit", "ledger_debit"):
            if parsed.needs_clarification or (parsed.amount is None and parsed.quantity is None):
                msg = "Kripya nishchit rashi (exact amount) batayein. Udhaaran: 'Mishra ji ne 500 rupaye udhaar li' ya 'Sharma ji ne 500 jama kiye'."
                return {
                    "type": "clarification_needed",
                    "action": "clarification_needed",
                    "requires_clarification": True,
                    "reason": parsed.clarification_reason or "missing_amount",
                    "message": msg,
                    "reply": msg,
                }

            raw_name = (parsed.customer_name or "").strip()
            if not raw_name:
                msg = "Kripya grahak ka naam batayein."
                return {
                    "type": "clarification_needed",
                    "action": "clarification_needed",
                    "requires_clarification": True,
                    "reason": "missing_customer",
                    "message": msg,
                    "reply": msg,
                }

            item_desc: Optional[str] = None
            sale_items: Optional[List[Dict[str, Any]]] = None

            if parsed.intent == "ledger_debit" and parsed.amount is None and parsed.quantity is not None:
                item_cand = (parsed.item_name or "").strip()
                prod = None
                if item_cand:
                    prod = conn.execute(
                        """
                        SELECT id, name, selling_price
                        FROM products
                        WHERE business_id=? AND LOWER(name) LIKE ?
                          AND selling_price IS NOT NULL AND selling_price > 0
                        """,
                        (business_id, f"%{item_cand.lower()}%"),
                    ).fetchone()
                if not prod:
                    msg = f"'{item_cand or 'item'}' ka selling price records mein nahi mila. Kripya sahi rate ya exact amount batayein."
                    return {
                        "type": "clarification_needed",
                        "action": "clarification_needed",
                        "requires_clarification": True,
                        "reason": "unpriced_item",
                        "item": item_cand,
                        "message": msg,
                        "reply": msg,
                    }
                amount = round(float(parsed.quantity) * float(prod["selling_price"]), 2)
                item_desc = f"{parsed.quantity:g} {parsed.unit or ''} {prod['name']}".strip()
                sale_items = [{"name": prod["name"], "quantity": parsed.quantity, "price": amount}]
            else:
                amount = float(parsed.amount or 0.0)
                if amount <= 0:
                    msg = "Kripya 0 se zyada nishchit rashi (exact amount) batayein."
                    return {
                        "type": "clarification_needed",
                        "action": "clarification_needed",
                        "requires_clarification": True,
                        "reason": "invalid_amount",
                        "message": msg,
                        "reply": msg,
                    }
                if parsed.intent == "ledger_debit":
                    item_desc = (parsed.item_name or "Kirana Item").strip()
                    sale_items = [{"name": item_desc, "quantity": 1, "price": amount}]

            # Read-only customer lookup (no customer row is written until proposal approval)
            cust = SharedAIBrain.find_customer_live(conn, business_id, raw_name)
            if cust:
                cust_id = cust["id"]
                cust_name = cust["name"]
                curr_balance = cust["current_balance"]
            else:
                cust_id = None
                titled = raw_name.title()
                cust_name = titled if titled.lower().endswith(" ji") else f"{titled} ji"
                curr_balance = 0.0

            is_debit = parsed.intent == "ledger_debit"
            return ProposalEngine.create_ledger_proposal(
                conn=conn,
                business_id=business_id,
                actor_id=actor_id,
                customer_id=cust_id,
                customer_name=cust_name,
                current_balance=curr_balance,
                entry_type="debit" if is_debit else "credit",
                amount=amount,
                notes=f"Voice Udhaar: {text}" if is_debit else f"Voice Bookkeeping: {text}",
                source="voice",
                record_sale=is_debit,
                sale_items=sale_items,
                payment_mode="udhaar",
                sale_date=now_ts[:10],
                item_recorded=item_desc,
            )

        # Fallback for unrecognized voice commands (no database writes)
        return {
            "type": "general_voice_noted",
            "action": "general_voice_noted",
            "reply": f"Command darj kar liya gaya hai: '{text}'. Kripya 'Mishra ji ne 5kg daal udhaar li' ya 'Sharma ji ne 500 jama kiye' bolein."
        }


class SupplierRateAnalyzer:
    """
    Compares the shop's product cost prices against Mandi / wholesale benchmark rates.
    Alerts shopkeeper when their distributor is overcharging.
    """
    @staticmethod
    def _build_keyword_automaton(
        bm_list: List[Tuple[str, Dict[str, Any]]]
    ) -> Tuple[List[Dict[str, int]], List[int], List[int]]:
        """
        Compiles lowercase benchmark keywords (len > 3) into an Aho-Corasick
        automaton where each state stores the minimum bm_list index matching at
        or as a suffix of that state.
        """
        no_match = len(bm_list)
        goto: List[Dict[str, int]] = [{}]
        min_rank: List[int] = [no_match]

        for rank, (bm_name, _) in enumerate(bm_list):
            for word in bm_name.split():
                if len(word) <= 3:
                    continue
                state = 0
                for ch in word:
                    nxt = goto[state].get(ch)
                    if nxt is None:
                        nxt = len(goto)
                        goto[state][ch] = nxt
                        goto.append({})
                        min_rank.append(no_match)
                    state = nxt
                if rank < min_rank[state]:
                    min_rank[state] = rank

        fail = [0] * len(goto)
        queue = deque(goto[0].values())
        while queue:
            state = queue.popleft()
            f_state = fail[state]
            for ch, nxt in goto[state].items():
                queue.append(nxt)
                fb = f_state
                while fb and ch not in goto[fb]:
                    fb = fail[fb]
                fail_nxt = goto[fb].get(ch, 0)
                fail[nxt] = fail_nxt
                if min_rank[fail_nxt] < min_rank[nxt]:
                    min_rank[nxt] = min_rank[fail_nxt]

        return goto, fail, min_rank

    @staticmethod
    def analyze_margins_and_savings(
        conn: sqlite3.Connection,
        business_id: str,
        products: Optional[List[Any]] = None
    ) -> Dict[str, Any]:
        if products is None:
            shop_prods = conn.execute(
                "SELECT name, category, cost_price, selling_price, quantity, unit FROM products WHERE business_id=? AND cost_price > 0",
                (business_id,)
            ).fetchall()
        else:
            shop_prods = products

        benchmarks = conn.execute("SELECT * FROM supplier_benchmarks").fetchall()
        bm_map = {b["item_name"].lower(): dict(b) for b in benchmarks}
        bm_list = list(bm_map.items())
        no_match = len(bm_list)

        if not shop_prods or not bm_list:
            return {
                "total_monthly_saving_potential": 0.0,
                "arbitrage_count": 0,
                "opportunities": []
            }

        goto, fail, min_rank = SupplierRateAnalyzer._build_keyword_automaton(bm_list)
        root_goto = goto[0]
        if not root_goto:
            return {
                "total_monthly_saving_potential": 0.0,
                "arbitrage_count": 0,
                "opportunities": []
            }

        arbitrage_opportunities = []
        total_monthly_saving_potential = 0.0

        for p in shop_prods:
            cost = p["cost_price"] or 0.0
            if cost <= 0:
                continue

            p_name = p["name"].lower()

            # Match earliest benchmark in bm_map by keyword substring via Aho-Corasick
            state = 0
            best = no_match
            for ch in p_name:
                while state:
                    nxt = goto[state].get(ch)
                    if nxt is not None:
                        state = nxt
                        break
                    state = fail[state]
                else:
                    state = root_goto.get(ch, 0)

                rank = min_rank[state]
                if rank < best:
                    best = rank
                    if best == 0:
                        break

            matched_bm = bm_list[best][1] if best < no_match else None

            if matched_bm:
                mandi_rate = matched_bm["mandi_rate"]
                if cost > mandi_rate:
                    diff_per_unit = round(cost - mandi_rate, 2)
                    estimated_monthly_volume = max(p["quantity"] * 2.5, 30.0)
                    monthly_saving = round(diff_per_unit * estimated_monthly_volume, 2)
                    total_monthly_saving_potential += monthly_saving

                    arbitrage_opportunities.append({
                        "product_name": p["name"],
                        "your_cost_price": cost,
                        "mandi_wholesale_rate": mandi_rate,
                        "extra_cost_per_unit": diff_per_unit,
                        "unit": p["unit"] or matched_bm["unit"],
                        "estimated_monthly_saving": monthly_saving,
                        "recommendation": f"{p['name']} par aapka supplier ₹{diff_per_unit}/unit zyada le raha hai. Mandi rate ₹{mandi_rate} hai. Monthly bachat: ₹{monthly_saving:g}!"
                    })

        arbitrage_opportunities.sort(key=lambda x: x["estimated_monthly_saving"], reverse=True)

        return {
            "total_monthly_saving_potential": round(total_monthly_saving_potential, 2),
            "arbitrage_count": len(arbitrage_opportunities),
            "opportunities": arbitrage_opportunities
        }


# ==============================================================================
# 5. PHASE 4: SUBSCRIPTION & TIER GOVERNANCE (MMP)
# ==============================================================================

TIER_PLANS = {
    "free": {
        "name": "DukaanMitra Free Starter",
        "monthly_fee": 0.0,
        "max_sales_per_month": 50,
        "features": ["manual_whatsapp_redirect", "basic_inventory", "basic_ledger"]
    },
    "basic": {
        "name": "Basic Plan",
        "monthly_fee": 1999.0,
        "max_sales_per_month": 10000,
        "features": [
            "magic_button_insights",
            "csv_import",
            "voice_bookkeeping",
            "manual_whatsapp_redirect",
            "basic_inventory",
            "basic_ledger"
        ]
    },
    "pro": {
        "name": "Pro Plan",
        "monthly_fee": 4999.0,
        "max_sales_per_month": 999999,
        "features": [
            "magic_button_insights",
            "csv_import",
            "voice_bookkeeping",
            "openwa_autopilot_marketing",
            "supplier_mandi_analyzer",
            "priority_support"
        ]
    },
    "enterprise": {
        "name": "Enterprise Plan",
        "monthly_fee": 9999.0,
        "max_sales_per_month": 9999999,
        "features": [
            "magic_button_insights",
            "csv_import",
            "voice_bookkeeping",
            "openwa_autopilot_marketing",
            "supplier_mandi_analyzer",
            "priority_support",
            "multi_store_analytics",
            "dedicated_account_manager"
        ]
    },
    "silver_299": {
        "name": "DukaanMitra Silver Pro (₹299/mo)",
        "monthly_fee": 299.0,
        "max_sales_per_month": 10000,
        "features": ["magic_button_insights", "csv_import", "voice_bookkeeping", "manual_whatsapp_redirect"]
    },
    "gold_599": {
        "name": "DukaanMitra Gold Superintelligence (₹599/mo)",
        "monthly_fee": 599.0,
        "max_sales_per_month": 999999,
        "features": ["magic_button_insights", "csv_import", "voice_bookkeeping", "openwa_autopilot_marketing", "supplier_mandi_analyzer", "priority_support"]
    }
}

INTERNAL_AUTH_MAX_SKEW_SECONDS = 300


def _get_subscription_cache_ttl_seconds() -> int:
    try:
        return max(1, int(os.getenv("SUBSCRIPTION_CACHE_TTL_SECONDS", "300")))
    except ValueError:
        return 300


def _sign_internal_request(secret: str, method: str, path: str, body: str = "", timestamp: Optional[str] = None) -> Dict[str, str]:
    ts = timestamp if timestamp is not None else str(int(time.time()))
    payload = f"{ts}.{method.upper()}.{path}.{body}".encode("utf-8")
    sig = hmac.new(secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()
    return {"x-internal-timestamp": ts, "x-internal-signature": sig}


def _verify_internal_request(headers: Any, method: str, path: str, body: str = "") -> bool:
    secret = os.getenv("INTERNAL_SYNC_SECRET", "")
    if not secret:
        return False

    timestamp = headers.get("x-internal-timestamp")
    signature = headers.get("x-internal-signature")
    if not timestamp or not signature:
        return False

    try:
        parsed_ts = int(timestamp)
    except (TypeError, ValueError):
        return False

    if abs(int(time.time()) - parsed_ts) > INTERNAL_AUTH_MAX_SKEW_SECONDS:
        return False

    expected = _sign_internal_request(secret, method, path, body, timestamp)["x-internal-signature"]
    return hmac.compare_digest(expected, signature)


def _is_cache_fresh(synced_at: Optional[str], ttl_seconds: int) -> bool:
    if not synced_at:
        return False
    try:
        parsed = datetime.fromisoformat(synced_at.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        age = (datetime.now(timezone.utc) - parsed).total_seconds()
        return 0 <= age <= ttl_seconds
    except ValueError:
        return False


def _fetch_remote_subscription(business_id: str) -> Optional[Dict[str, Any]]:
    base_url = os.getenv("SUBSCRIPTION_SYNC_BASE_URL", "").strip().rstrip("/")
    secret = os.getenv("INTERNAL_SYNC_SECRET", "").strip()
    if not base_url or not secret:
        return None

    path = f"/api/internal/subscriptions/{urllib.parse.quote(business_id, safe='')}"
    url = f"{base_url}{path}"
    signed_headers = _sign_internal_request(secret, "GET", path, "")

    try:
        res = httpx.get(url, headers=signed_headers, timeout=5.0)
        if res.status_code == 404:
            return {
                "business_id": business_id,
                "plan_tier": "free",
                "status": "inactive",
                "monthly_fee": 0.0,
                "expires_at": now_iso(),
                "plan_details": TIER_PLANS["free"],
                "source": "firestore",
            }
        if res.status_code >= 400:
            return None
        data = res.json()
        plan_tier = data.get("plan_tier") or "free"
        if plan_tier not in TIER_PLANS:
            plan_tier = "free"
        tier_info = dict(TIER_PLANS[plan_tier])
        if isinstance(data.get("features"), list):
            tier_info["features"] = data["features"]
        if isinstance(data.get("plan_name"), str) and data["plan_name"]:
            tier_info["name"] = data["plan_name"]
        if isinstance(data.get("max_sales_per_month"), (int, float)):
            tier_info["max_sales_per_month"] = int(data["max_sales_per_month"])
        monthly_fee = float(data.get("monthly_fee", tier_info["monthly_fee"]))
        tier_info["monthly_fee"] = monthly_fee
        return {
            "business_id": business_id,
            "plan_tier": plan_tier,
            "status": data.get("status") or "active",
            "monthly_fee": monthly_fee,
            "expires_at": data.get("expires_at") or (datetime.now(timezone.utc) + timedelta(days=30)).isoformat(),
            "plan_details": tier_info,
            "source": data.get("source") or "firestore",
        }
    except Exception:
        return None


def _upsert_subscription_cache(conn: sqlite3.Connection, sub: Dict[str, Any]) -> None:
    now_ts = now_iso()
    expires_at = sub.get("expires_at") or (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()
    features = sub.get("plan_details", {}).get("features", TIER_PLANS["free"]["features"])
    try:
        conn.execute(
            """
            INSERT INTO shop_subscriptions (business_id, plan_tier, status, monthly_fee, features_json, expires_at, created_at)
            VALUES(?,?,?,?,?,?,?)
            ON CONFLICT(business_id) DO UPDATE SET
                plan_tier=excluded.plan_tier,
                status=excluded.status,
                monthly_fee=excluded.monthly_fee,
                features_json=excluded.features_json,
                expires_at=excluded.expires_at
            """,
            (
                sub["business_id"],
                sub["plan_tier"],
                sub["status"],
                float(sub["monthly_fee"]),
                json.dumps(features),
                expires_at,
                now_ts,
            ),
        )
        conn.execute(
            """
            INSERT INTO shop_subscription_sync_meta (business_id, synced_at)
            VALUES(?,?)
            ON CONFLICT(business_id) DO UPDATE SET synced_at=excluded.synced_at
            """,
            (sub["business_id"], now_ts),
        )
        conn.commit()
    except sqlite3.IntegrityError:
        # Unknown business_id not yet present in local businesses table: return entitlement without crashing.
        pass


def get_or_create_subscription(conn: sqlite3.Connection, business_id: str) -> Dict[str, Any]:
    ttl_seconds = _get_subscription_cache_ttl_seconds()
    row = conn.execute("SELECT * FROM shop_subscriptions WHERE business_id=?", (business_id,)).fetchone()

    if row:
        meta_row = conn.execute(
            "SELECT synced_at FROM shop_subscription_sync_meta WHERE business_id=?",
            (business_id,),
        ).fetchone()
        synced_at = meta_row["synced_at"] if meta_row else None
        if _is_cache_fresh(synced_at, ttl_seconds):
            tier_info = TIER_PLANS.get(row["plan_tier"], TIER_PLANS["free"])
            return {
                "business_id": business_id,
                "plan_tier": row["plan_tier"],
                "status": row["status"],
                "monthly_fee": float(row["monthly_fee"]),
                "expires_at": row["expires_at"],
                "plan_details": tier_info,
                "source": "cache",
            }

    remote = _fetch_remote_subscription(business_id)
    if remote is not None:
        _upsert_subscription_cache(conn, remote)
        return remote

    if row:
        tier_info = TIER_PLANS.get(row["plan_tier"], TIER_PLANS["free"])
        return {
            "business_id": business_id,
            "plan_tier": row["plan_tier"],
            "status": row["status"],
            "monthly_fee": float(row["monthly_fee"]),
            "expires_at": row["expires_at"],
            "plan_details": tier_info,
            "source": "cache_stale",
        }

    # Missing or unpaid shops default strictly to free (never auto-enrolled in gold_599).
    default_sub = {
        "business_id": business_id,
        "plan_tier": "free",
        "status": "active",
        "monthly_fee": 0.0,
        "expires_at": (datetime.now(timezone.utc) + timedelta(days=365)).isoformat(),
        "plan_details": TIER_PLANS["free"],
        "source": "default_free",
    }
    _upsert_subscription_cache(conn, default_sub)
    return default_sub


def record_subscription_upgrade(
    conn: sqlite3.Connection,
    business_id: str,
    target_tier: str,
    payment_reference: Optional[str] = None,
    actor_id: Optional[str] = None,
    verified: bool = True,
) -> Dict[str, Any]:
    """
    Appends an immutable audit row to `subscription_events` and links verified paid
    billing events to `ledger_entries` before updating `shop_subscriptions`.
    """
    if target_tier not in TIER_PLANS:
        raise ValueError(f"Unknown subscription tier: {target_tier}")

    now_ts = now_iso()
    exp_ts = (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()
    plan_info = TIER_PLANS[target_tier]
    new_fee = float(plan_info["monthly_fee"])

    existing = conn.execute(
        "SELECT plan_tier, monthly_fee FROM shop_subscriptions WHERE business_id=?",
        (business_id,),
    ).fetchone()
    prev_tier = existing["plan_tier"] if existing else "free"
    prev_fee = float(existing["monthly_fee"]) if existing else 0.0

    if new_fee > prev_fee:
        event_type = "upgrade"
    elif new_fee < prev_fee:
        event_type = "downgrade"
    else:
        event_type = "renewal"

    event_id = "subevt_" + str(uuid.uuid4())
    ledger_entry_id: Optional[str] = None
    pay_ref = payment_reference or f"bill_{event_id}"

    # Link verified paid billing events to ledger_entries before updating shop_subscriptions
    if new_fee > 0.0 and verified:
        idemp_key = f"sub_bill_{business_id}_{pay_ref}"
        existing_ledger = conn.execute(
            "SELECT id FROM ledger_entries WHERE business_id=? AND idempotency_key=?",
            (business_id, idemp_key),
        ).fetchone()
        if existing_ledger:
            ledger_entry_id = existing_ledger["id"]
        else:
            ledger_entry_id = "ledg_" + str(uuid.uuid4())
            conn.execute(
                """
                INSERT INTO ledger_entries (
                    id, business_id, customer_id, entry_type, amount, notes,
                    idempotency_key, created_at, created_by
                ) VALUES (?,?,?,?,?,?,?,?,?)
                """,
                (
                    ledger_entry_id,
                    business_id,
                    None,
                    "credit",
                    new_fee,
                    f"Verified subscription billing: {target_tier} (ref: {pay_ref})",
                    idemp_key,
                    now_ts,
                    actor_id or "billing_system",
                ),
            )

    # Append immutable audit row to subscription_events BEFORE updating shop_subscriptions
    conn.execute(
        """
        INSERT INTO subscription_events (
            id, business_id, previous_tier, new_tier, previous_monthly_fee,
            new_monthly_fee, event_type, ledger_entry_id, payment_reference,
            verified, actor_id, created_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        """,
        (
            event_id,
            business_id,
            prev_tier,
            target_tier,
            prev_fee,
            new_fee,
            event_type,
            ledger_entry_id,
            pay_ref,
            1 if verified else 0,
            actor_id,
            now_ts,
        ),
    )

    conn.execute(
        """
        INSERT INTO shop_subscriptions (business_id, plan_tier, status, monthly_fee, features_json, expires_at, created_at)
        VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(business_id) DO UPDATE SET
            plan_tier=excluded.plan_tier,
            status=excluded.status,
            monthly_fee=excluded.monthly_fee,
            features_json=excluded.features_json,
            expires_at=excluded.expires_at
        """,
        (business_id, target_tier, "active", new_fee, json.dumps(plan_info["features"]), exp_ts, now_ts),
    )

    return {
        "status": "upgraded",
        "business_id": business_id,
        "previous_tier": prev_tier,
        "new_tier": target_tier,
        "event_type": event_type,
        "event_id": event_id,
        "ledger_entry_id": ledger_entry_id,
        "verified": verified,
        "plan_name": plan_info["name"],
        "monthly_fee": new_fee,
        "expires_at": exp_ts,
    }


# ==============================================================================
# 6. FASTAPI ROUTER & REST ENDPOINTS
# ==============================================================================

router = APIRouter(prefix="/api/v1/core-brain", tags=["DukaanMitra Core Brain Engine"])

class VoiceInput(BaseModel):
    voice_text: str = Field(min_length=2, max_length=500, description="Hindi/Hinglish speech-to-text transcript")
    actor_id: Optional[str] = None

class AutopilotRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dry_run: bool = True
    customer_phone: Optional[str] = None

class SubscriptionUpgrade(BaseModel):
    target_tier: str = Field(..., pattern="^(free|basic|pro|enterprise|silver_299|gold_599)$")
    status: str = "active"
    monthly_fee: Optional[float] = None
    expires_at: Optional[str] = None
    order_id: Optional[str] = None
    payment_id: Optional[str] = None
    razorpay_signature: Optional[str] = None
    payment_reference: Optional[str] = None
    actor_id: Optional[str] = None
    verified: bool = True

def _open_db_conn() -> sqlite3.Connection:
    from app import DB_PATH
    return open_db(DB_PATH, check_same_thread=False)


def get_db_conn():
    conn = _open_db_conn()
    try:
        yield conn
    finally:
        conn.close()


@router.get("/magic-insights/{business_id}")
def get_magic_insights(
    business_id: str,
    auth_ctx: AuthContext = Depends(require_shop_member),
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """
    The 'Magic Button' (Aaj ki AI Insights) endpoint.
    Aggregates:
    1. Urgent Re-order List (Stock khatam hone wala maal)
    2. Missed Customers List (Toote hue regular grahak)
    3. Ready Offers (Hinglish marketing copy with 1-tap WhatsApp wa.me links)
    """
    # Load products once and share across urgent reorders and supplier arbitrage
    products = conn.execute(
        """
        SELECT id, name, category, unit, quantity, reorder_level, cost_price, selling_price
        FROM products
        WHERE business_id=?
        """,
        (business_id,)
    ).fetchall()

    # 1. Urgent Reorders
    reorders = CoreBrainEngine.detect_urgent_reorders(conn, business_id, products=products)

    # 2. Customer Frequency & Missed Customers
    frequencies = CoreBrainEngine.calculate_customer_frequencies(conn, business_id)
    missed = CoreBrainEngine.detect_missed_customers(frequencies)

    # Fetch shop name
    biz = conn.execute("SELECT name FROM businesses WHERE id=?", (business_id,)).fetchone()
    shop_name = biz["name"] if biz else "DukaanMitra Kirana Store"

    # 3. Ready Offers in Hinglish with wa.me link
    offers = CoreBrainEngine.generate_ready_offers(missed, shop_name=shop_name)

    # Supplier arbitrage summary
    supplier_analysis = SupplierRateAnalyzer.analyze_margins_and_savings(conn, business_id, products=products)

    return {
        "status": "success",
        "business_id": business_id,
        "shop_name": shop_name,
        "generated_at": now_iso(),
        "summary": {
            "urgent_reorder_count": len(reorders),
            "missed_customers_count": len(missed),
            "total_ready_offers": len(offers),
            "potential_supplier_savings": supplier_analysis["total_monthly_saving_potential"]
        },
        "urgent_reorders": reorders,
        "missed_customers": missed,
        "ready_offers": offers,
        "supplier_arbitrage": supplier_analysis
    }


@router.post("/upload-csv/{business_id}")
def upload_csv(
    business_id: str,
    file: UploadFile = File(...),
    auth_ctx: AuthContext = Depends(require_shop_member),
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """
    Phase 2: Ingests CSV from Vyapar, Khatabook, or legacy POS spreadsheets.
    Auto-populates products, customers, and sales logs.
    """
    content_bytes = file.file.read(5 * 1024 * 1024)
    csv_text = content_bytes.decode("utf-8", errors="replace")
    try:
        result = CsvImporter.parse_and_ingest(conn, business_id, csv_text)
        conn.commit()
        return result
    except Exception as e:
        raise HTTPException(400, f"CSV parsing failed: {str(e)}")


@router.post("/voice-bookkeeping/{business_id}")
def voice_bookkeeping(
    business_id: str,
    body: VoiceInput,
    auth_ctx: AuthContext = Depends(require_shop_member),
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """
    Phase 3: Voice Bookkeeping.
    Takes voice transcript (e.g. 'Mishra ji ne 5kg daal udhaar li') and creates
    a pending ledger proposal requiring Owner/Manager approval, or returns a
    structured clarification response without writing to the database.
    """
    try:
        result = VoiceBookkeepingParser.parse_speech_command(
            conn,
            business_id,
            body.voice_text,
            actor_id=body.actor_id or "voice_agent",
        )
    except SecurityPolicyException as spe:
        raise HTTPException(status_code=spe.code, detail=spe.message)

    if result.get("type") == "business_not_found":
        raise HTTPException(status_code=404, detail=result["message"])

    conn.commit()
    return result


@router.get("/supplier-arbitrage/{business_id}")
def get_supplier_arbitrage(
    business_id: str,
    auth_ctx: AuthContext = Depends(require_shop_member),
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """
    Phase 3: Supplier Rate Analyzer.
    Compares internal cost prices against Mandi benchmark rates.
    """
    return SupplierRateAnalyzer.analyze_margins_and_savings(conn, business_id)


def _load_marketing_offers(business_id: str) -> List[Dict[str, Any]]:
    conn = _open_db_conn()
    try:
        frequencies = CoreBrainEngine.calculate_customer_frequencies(conn, business_id)
        missed = CoreBrainEngine.detect_missed_customers(frequencies)
        biz = conn.execute("SELECT name FROM businesses WHERE id=?", (business_id,)).fetchone()
        shop_name = biz["name"] if biz else "DukaanMitra Kirana Store"
        return CoreBrainEngine.generate_ready_offers(missed, shop_name=shop_name)
    finally:
        conn.close()


@router.post("/autopilot-marketing/{business_id}")
async def autopilot_marketing(
    business_id: str,
    body: AutopilotRequest,
    request: Request,
    auth_ctx: AuthContext = Depends(require_shop_member),
):
    """
    Phase 3: Auto-Pilot WhatsApp Marketing via OpenWA Gateway (Port 2785).
    Sends or previews automated offers to missed customers.
    """
    openwa_base_url = os.getenv("OPENWA_BASE_URL", "").strip()
    if not body.dry_run and not openwa_base_url:
        raise HTTPException(status_code=500, detail="OPENWA_BASE_URL is not configured on the server")

    offers = await asyncio.to_thread(_load_marketing_offers, business_id)

    if not offers:
        return {"status": "success", "message": "No missed customers requiring offers today."}

    targets = []
    for off in offers:
        phone = re.sub(r"\D", "", off.get("phone") or "")
        if not phone:
            continue
        formatted_phone = f"91{phone}" if len(phone) == 10 else phone
        targets.append((formatted_phone, off["message_text"]))

    if body.dry_run:
        results = [
            {
                "recipient": formatted_phone,
                "status": "simulated_queued",
                "preview": message_text
            }
            for formatted_phone, message_text in targets
        ]
    else:
        openwa_endpoint = f"{openwa_base_url.rstrip('/')}/api/sendText"
        sem = asyncio.Semaphore(10)

        async def _send_one(client: httpx.AsyncClient, formatted_phone: str, message_text: str) -> Dict[str, Any]:
            async with sem:
                try:
                    res = await client.post(
                        openwa_endpoint,
                        json={
                            "chatId": f"{formatted_phone}@c.us",
                            "text": message_text
                        },
                        headers={"Content-Type": "application/json"},
                        timeout=5.0
                    )
                    res.raise_for_status()
                    res_data = res.json()
                    return {"recipient": formatted_phone, "status": "sent", "response": res_data}
                except Exception as e:
                    return {"recipient": formatted_phone, "status": "gateway_offline_queued", "error": str(e)}

        shared_client = getattr(request.app.state, "http_client", None)
        if shared_client is not None:
            results = list(await asyncio.gather(*(_send_one(shared_client, phone, text) for phone, text in targets)))
        else:
            async with httpx.AsyncClient() as fallback_client:
                results = list(await asyncio.gather(*(_send_one(fallback_client, phone, text) for phone, text in targets)))

    return {
        "status": "success",
        "mode": "dry_run" if body.dry_run else "live_broadcast",
        "total_targets": len(results),
        "broadcast_log": results
    }


@router.get("/subscription/{business_id}")
def get_subscription(
    business_id: str,
    auth_ctx: AuthContext = Depends(require_shop_member),
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """Phase 4: View active monetization plan."""
    return get_or_create_subscription(conn, business_id)


@router.post("/subscription/{business_id}/upgrade")
async def upgrade_subscription(
    business_id: str,
    request: Request,
    conn: sqlite3.Connection = Depends(get_db_conn),
):
    """
    Phase 4: Signed internal subscription sync callback OR owner-authenticated
    verified-payment tier upgrade. Rejects unverified direct client upgrades.
    """
    raw_bytes = await request.body()
    raw_body = raw_bytes.decode("utf-8", errors="replace")

    if _verify_internal_request(request.headers, "POST", request.url.path, raw_body):
        try:
            payload = json.loads(raw_body) if raw_body else {}
            body = SubscriptionUpgrade(**payload)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Invalid subscription sync payload: {exc}")

        exp_ts = body.expires_at or (datetime.now(timezone.utc) + timedelta(days=30)).isoformat()
        plan_info = TIER_PLANS[body.target_tier]
        monthly_fee = float(body.monthly_fee) if body.monthly_fee is not None else float(plan_info["monthly_fee"])

        sub = {
            "business_id": business_id,
            "plan_tier": body.target_tier,
            "status": body.status or "active",
            "monthly_fee": monthly_fee,
            "expires_at": exp_ts,
            "plan_details": plan_info,
        }
        _upsert_subscription_cache(conn, sub)

        return {
            "status": "synced",
            "business_id": business_id,
            "new_tier": body.target_tier,
            "plan_name": plan_info["name"],
            "monthly_fee": monthly_fee,
            "expires_at": exp_ts,
        }

    auth_header = request.headers.get("authorization")
    if not auth_header:
        raise HTTPException(
            status_code=403,
            detail={
                "error": "direct_upgrade_disabled",
                "message": "Unverified client upgrades are not permitted. Complete checkout via Razorpay.",
                "checkout_endpoint": "/api/create-order",
            },
        )

    auth_ctx = require_auth(authorization=auth_header)
    verify_shop_membership_or_403(conn, auth_ctx, business_id)
    if auth_ctx.role != "owner":
        raise HTTPException(status_code=403, detail="Only shop owners can modify subscription tiers")

    try:
        payload = json.loads(raw_body) if raw_body else {}
        body = SubscriptionUpgrade(**payload)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid subscription upgrade payload: {exc}")

    now_ts = now_iso()
    plan_info = TIER_PLANS[body.target_tier]
    verified_payment_ref = body.payment_id or body.payment_reference

    if body.target_tier != "free":
        verified_row = None
        if body.payment_id:
            verified_row = conn.execute(
                """
                SELECT * FROM subscription_payments
                WHERE business_id=? AND plan_tier=? AND payment_id=? AND status='verified'
                """,
                (business_id, body.target_tier, body.payment_id),
            ).fetchone()
        else:
            verified_row = conn.execute(
                """
                SELECT * FROM subscription_payments
                WHERE business_id=? AND plan_tier=? AND status='verified'
                ORDER BY verified_at DESC LIMIT 1
                """,
                (business_id, body.target_tier),
            ).fetchone()

        if verified_row:
            verified_payment_ref = verified_payment_ref or verified_row["payment_id"]
        else:
            if body.order_id and body.payment_id and body.razorpay_signature:
                razorpay_secret = os.getenv("RAZORPAY_KEY_SECRET", "").strip()
                if not razorpay_secret:
                    raise HTTPException(status_code=500, detail="RAZORPAY_KEY_SECRET is not configured")
                expected_sig = hmac.new(
                    razorpay_secret.encode("utf-8"),
                    f"{body.order_id}|{body.payment_id}".encode("utf-8"),
                    hashlib.sha256,
                ).hexdigest()
                if not hmac.compare_digest(expected_sig, body.razorpay_signature.strip()):
                    raise HTTPException(status_code=402, detail="Invalid payment verification signature")
                conn.execute(
                    """
                    INSERT OR IGNORE INTO subscription_payments
                    (id, business_id, plan_tier, order_id, payment_id, amount, status, verified_at)
                    VALUES(?,?,?,?,?,?,?,?)
                    """,
                    (
                        str(uuid.uuid4()),
                        business_id,
                        body.target_tier,
                        body.order_id,
                        body.payment_id,
                        plan_info["monthly_fee"],
                        "verified",
                        now_ts,
                    ),
                )
            else:
                raise HTTPException(
                    status_code=402,
                    detail="Verified payment is required before activating a paid subscription tier",
                )

    result = record_subscription_upgrade(
        conn=conn,
        business_id=business_id,
        target_tier=body.target_tier,
        payment_reference=verified_payment_ref,
        actor_id=auth_ctx.user_id,
        verified=True,
    )
    conn.commit()
    return result


@router.post("/snapshots/run")
def trigger_daily_snapshots(snapshot_date: Optional[str] = None):
    """Triggers the daily MRR snapshot reconciliation job across all businesses."""
    from app import DB_PATH
    from mrr_snapshots import run_daily_snapshot_job
    return run_daily_snapshot_job(DB_PATH, snapshot_date=snapshot_date)


@router.get("/snapshots/{business_id}")
def list_business_snapshots(business_id: str, conn: sqlite3.Connection = Depends(get_db_conn)):
    """Returns append-only daily MRR snapshots for a business ordered chronologically."""
    rows = conn.execute(
        "SELECT * FROM mrr_daily_snapshots WHERE business_id=? ORDER BY snapshot_date ASC",
        (business_id,),
    ).fetchall()
    return {"business_id": business_id, "snapshots": [dict(r) for r in rows]}


def register_core_brain_routes(app: FastAPI, db_path: str):
    """Registers Core Brain schema and routes with the main FastAPI instance."""
    init_core_brain_db(db_path)
    app.include_router(router)
