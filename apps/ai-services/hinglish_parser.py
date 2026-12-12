"""
Unified Deterministic Hinglish / Hindi / English Intent Parser for DukaanMitra AI Services.

Shared by:
- apps/ai-services/superintelligence.py (SharedAIBrain.process_command)
- apps/ai-services/app.py (interpret_command)
- apps/ai-services/core_brain.py (VoiceBookkeepingParser.parse_speech_command)

Design goals:
- Fast, deterministic, zero external ML dependencies.
- Strict separation of payment keywords (credit) from debt keywords (debit).
- Valid single-escaped raw regex patterns for Hinglish and English stock commands.
- Structured clarification flags when exact amounts are omitted (no invented defaults).
"""

import re
from dataclasses import dataclass

# Strict keyword boundaries: payments (credit) vs debt (debit)
PAYMENT_KEYWORDS = ("jama", "diye", "paid", "chukaaye")
DEBT_KEYWORDS = ("udhaari", "udhari", "udhaar", "debt", "baaki")

PAYMENT_KW_PATTERN = r"(?:jama|diye|paid|chukaaye)"
DEBT_KW_PATTERN = r"(?:udhaari|udhari|udhaar|debt|baaki)"

CURRENCY_PATTERN = r"(?:rs\.?|inr|₹|rupaye|rupees)"
UNIT_PATTERN = (
    r"(?:kg|kilo|gram|gms?|liter|litre|ltr|l|packet|pkt|unit|pcs|bag|bottle|pouch|strip|box)"
)

NAME_CHARS = r"a-zA-Z\u0900-\u097F"

TOTAL_SALES_PHRASES = (
    "sales batao",
    "total sale",
    "today's sale",
    "today sale",
    "kitni bikri hui",
    "aaj ki bikri",
    "sales report",
)

LOW_STOCK_PHRASES = (
    "low stock",
    "stock low",
    "khatam",
    "kam stock",
    "reorder",
)

STOCK_QUERY_PHRASES = (
    "how many",
    "kitna stock",
    "stock of",
    "stock mein",
    "stock hai",
)

BALANCE_QUERY_WORDS = ("balance", "khata", "hisab")

# Trailing/filler tokens stripped when cleaning extracted customer names
_CUSTOMER_STOPWORDS = re.compile(
    r"\b(?:ka|ki|ko|ke|ne|ji|se|for|to|from|by|of|add|record|likho|likh|do|karo)\b",
    re.IGNORECASE,
)


@dataclass
class ParsedIntent:
    intent: str
    raw_text: str
    # Ledger fields
    entry_type: str | None = None  # "credit" or "debit"
    customer_name: str | None = None
    amount: float | None = None
    # Item-based udhaar fields (e.g., "5kg daal")
    quantity: float | None = None
    unit: str | None = None
    item_name: str | None = None
    # Inventory fields
    product_name: str | None = None
    delta: float | None = None
    # Clarification metadata
    needs_clarification: bool = False
    clarification_reason: str | None = None


def clean_customer_name(raw_name: str, preserve_ji: bool = False) -> str:
    """Normalizes an extracted customer name while preserving Devanagari and Latin text."""
    name = raw_name.strip()
    if preserve_ji:
        # Remove leading/trailing postpositions but keep honorific 'ji' if present
        name = re.sub(
            r"\b(?:ka|ki|ko|ke|ne|for|to|from|by|of|add|record)\b", " ", name, flags=re.IGNORECASE
        )
    else:
        name = _CUSTOMER_STOPWORDS.sub(" ", name)
    name = re.sub(r"\s+", " ", name).strip()
    return name


def _has_keyword(low: str, keywords: tuple) -> bool:
    return any(re.search(rf"\b{re.escape(kw)}\b", low) for kw in keywords)


def _parse_stock_update(low: str, raw_text: str) -> ParsedIntent | None:
    """
    Matches Hinglish and English inventory stock adjustment commands:
    - 'add Maggi by 5', 'increase Tata Salt by 10', 'badhao Maggi se 5'
    - 'Maggi stock 5 badhao', 'Maggi 5 add', 'Maggi stock 5 jodo'
    """
    # Avoid colliding with financial debt/payment commands like 'Add 500 debt for Ramesh'
    if _has_keyword(low, PAYMENT_KEYWORDS) or _has_keyword(low, DEBT_KEYWORDS):
        return None

    m = re.search(
        r"(?:add|increase|jodo|badhao|bhar do)\s+([\w .-]+?)\s+(?:by|se|ka)\s+(-?\d+(?:\.\d+)?)",
        low,
    )
    if not m:
        m = re.search(
            r"([\w .-]+?)\s+(?:stock\s+)?(-?\d+(?:\.\d+)?)\s+(?:add|badhao|jodo|bhar do)\b",
            low,
        )
    if m:
        product_name = m.group(1).strip()
        delta = float(m.group(2))
        if product_name:
            return ParsedIntent(
                intent="stock_update",
                raw_text=raw_text,
                product_name=product_name,
                delta=delta,
            )
    return None


def _parse_payment_credit(low: str, raw_text: str) -> ParsedIntent | None:
    """
    Matches payment / credit commands (jama, diye, paid, chukaaye).
    Always produces entry_type='credit'.
    """
    if not _has_keyword(low, PAYMENT_KEYWORDS):
        return None

    # Pattern 1: "<name> [ji] [ka/ki/ko/ne] [currency] <amount> [currency] <payment_kw> ..."
    # e.g. "Ramesh ka 500 jama likho", "Sharma ji ne 500 rupaye jama karwaye", "Mishra ji ne 200
    # rupaye jama kiye"
    m = re.search(
        rf"([{NAME_CHARS}\s]+?)\s+(?:ji\s+)?(?:ka|ki|ko|ne)\s+(?:{CURRENCY_PATTERN}\s*)?(\d+(?:\.\d+)?)\s*(?:{CURRENCY_PATTERN}\s*)?{PAYMENT_KW_PATTERN}\b",
        low,
    )
    if m:
        cname = clean_customer_name(m.group(1))
        amount = float(m.group(2))
        if cname:
            return ParsedIntent(
                intent="ledger_credit",
                raw_text=raw_text,
                entry_type="credit",
                customer_name=cname,
                amount=amount,
            )

    # Pattern 2: "<name> [ji] [currency] <amount> [currency] <payment_kw>" (no postposition)
    # e.g. "Ramesh 500 jama likho"
    m = re.search(
        rf"([{NAME_CHARS}\s]+?)\s+(?:{CURRENCY_PATTERN}\s*)?(\d+(?:\.\d+)?)\s*(?:{CURRENCY_PATTERN}\s*)?{PAYMENT_KW_PATTERN}\b",
        low,
    )
    if m:
        cname = clean_customer_name(m.group(1))
        amount = float(m.group(2))
        if cname:
            return ParsedIntent(
                intent="ledger_credit",
                raw_text=raw_text,
                entry_type="credit",
                customer_name=cname,
                amount=amount,
            )

    # Pattern 3: "<name> [ji] [ne] <payment_kw> [currency] <amount>"
    # e.g. "Ramesh paid 500", "Ramesh ne jama 500"
    m = re.search(
        rf"([{NAME_CHARS}\s]+?)\s+(?:ji\s+)?(?:ne\s+)?{PAYMENT_KW_PATTERN}\s+(?:of\s+)?(?:{CURRENCY_PATTERN}\s*)?(\d+(?:\.\d+)?)",
        low,
    )
    if m:
        cname = clean_customer_name(m.group(1))
        amount = float(m.group(2))
        if cname:
            return ParsedIntent(
                intent="ledger_credit",
                raw_text=raw_text,
                entry_type="credit",
                customer_name=cname,
                amount=amount,
            )

    # Pattern 4: "[currency] <amount> [currency] <payment_kw> (by|from|for|ka|ki|ne) <name>"
    # e.g. "500 paid by Ramesh", "jama 500 for Ramesh"
    m = re.search(
        rf"(?:{CURRENCY_PATTERN}\s*)?(\d+(?:\.\d+)?)\s*(?:{CURRENCY_PATTERN}\s*)?{PAYMENT_KW_PATTERN}\s+(?:by|from|for|to|ka|ki|ko|ne)\s+([{NAME_CHARS}\s]+)",
        low,
    )
    if not m:
        m = re.search(
            rf"{PAYMENT_KW_PATTERN}\s+(?:of\s+)?(?:{CURRENCY_PATTERN}\s*)?(\d+(?:\.\d+)?)\s*(?:{CURRENCY_PATTERN}\s*)?(?:by|from|for|to|ka|ki|ko|ne)\s+([{NAME_CHARS}\s]+)",
            low,
        )
    if m:
        amount = float(m.group(1))
        cname = clean_customer_name(m.group(2))
        if cname:
            return ParsedIntent(
                intent="ledger_credit",
                raw_text=raw_text,
                entry_type="credit",
                customer_name=cname,
                amount=amount,
            )

    # Payment keyword present but no explicit numeric amount -> request clarification
    if not re.search(r"\d", low):
        prefix = re.split(PAYMENT_KW_PATTERN, low, maxsplit=1)[0]
        cname = clean_customer_name(prefix) or None
        return ParsedIntent(
            intent="ledger_credit",
            raw_text=raw_text,
            entry_type="credit",
            customer_name=cname,
            amount=None,
            needs_clarification=True,
            clarification_reason="missing_amount",
        )

    return None


def _parse_debt_debit(low: str, raw_text: str) -> ParsedIntent | None:
    """
    Matches debt / udhaari commands (udhaari, udhari, udhaar, debt, baaki).
    Always produces entry_type='debit'.
    Handles both currency amounts and quantity+unit+item voice expressions.
    """
    if not _has_keyword(low, DEBT_KEYWORDS):
        return None

    # Pattern 1: Item-based udhaar with explicit product unit
    # e.g. "Mishra ji ne 5kg daal udhaar li", "Sharma ji ne 2 liter oil udhaar liya"
    m_item = re.search(
        rf"([{NAME_CHARS}\s]+?)\s+(?:ji\s+)?(?:ne|ko|ka|ki)?\s*"
        rf"(\d+(?:\.\d+)?)\s*({UNIT_PATTERN})\b\s*"
        rf"([\w\u0900-\u097F .-]+?)\s*{DEBT_KW_PATTERN}\b",
        low,
    )
    if m_item:
        cname = clean_customer_name(m_item.group(1))
        qty = float(m_item.group(2))
        unit = m_item.group(3).strip()
        item_name = m_item.group(4).strip()
        if cname:
            return ParsedIntent(
                intent="ledger_debit",
                raw_text=raw_text,
                entry_type="debit",
                customer_name=cname,
                amount=None,
                quantity=qty,
                unit=unit,
                item_name=item_name,
            )

    # Pattern 2: "(add|record)? <currency>? <amount> <currency>? <debt_kw> (for|to|ka|ki|ko) <name>"
    # e.g. "Add 500 debt for Ramesh"
    m_eng = re.search(
        rf"(?:(?:add|record)\s+)?(?:{CURRENCY_PATTERN}\s*)?(\d+(?:\.\d+)?)\s*(?:{CURRENCY_PATTERN}\s*)?{DEBT_KW_PATTERN}\s+(?:for|to|ka|ki|ko)\s+([{NAME_CHARS}\s]+)",
        low,
    )
    if m_eng:
        amount = float(m_eng.group(1))
        cname = clean_customer_name(m_eng.group(2))
        if cname:
            return ParsedIntent(
                intent="ledger_debit",
                raw_text=raw_text,
                entry_type="debit",
                customer_name=cname,
                amount=amount,
            )

    # Pattern 3: "<debt_kw> (of)? <currency>? <amount> <currency>? (for|to|ka|ki|ko) <name>"
    # e.g. "udhaari of 500 for Ramesh", "debt 500 for Ramesh"
    m_kw_first = re.search(
        rf"{DEBT_KW_PATTERN}\s+(?:of\s+)?(?:{CURRENCY_PATTERN}\s*)?(\d+(?:\.\d+)?)\s*(?:{CURRENCY_PATTERN}\s*)?(?:for|to|ka|ki|ko)\s+([{NAME_CHARS}\s]+)",
        low,
    )
    if m_kw_first:
        amount = float(m_kw_first.group(1))
        cname = clean_customer_name(m_kw_first.group(2))
        if cname:
            return ParsedIntent(
                intent="ledger_debit",
                raw_text=raw_text,
                entry_type="debit",
                customer_name=cname,
                amount=amount,
            )

    # Pattern 4: "<name> [ji] [ka/ki/ko/ne] [currency] <amount> [currency] <debt_kw>"
    # e.g. "Ramesh ki 500 udhaari likho", "Mishra ji ne 500 rupaye udhaar li", "Verma ji 400 rupaye
    # udhaar le gaye"
    m_std = re.search(
        rf"([{NAME_CHARS}\s]+?)\s+(?:ji\s+)?(?:ka|ki|ko|ne)?\s*(?:{CURRENCY_PATTERN}\s*)?(\d+(?:\.\d+)?)\s*(?:{CURRENCY_PATTERN}\s*)?{DEBT_KW_PATTERN}\b",
        low,
    )
    if m_std:
        cname = clean_customer_name(m_std.group(1))
        amount = float(m_std.group(2))
        if cname:
            return ParsedIntent(
                intent="ledger_debit",
                raw_text=raw_text,
                entry_type="debit",
                customer_name=cname,
                amount=amount,
            )

    # Pattern 5: "<name> [ji] [ka/ki/ko/ne] <debt_kw> [currency] <amount>"
    # e.g. "Ramesh udhari 500"
    m_rev = re.search(
        rf"([{NAME_CHARS}\s]+?)\s+(?:ji\s+)?(?:ka|ki|ko|ne\s+)?{DEBT_KW_PATTERN}\s+(?:of\s+)?(?:{CURRENCY_PATTERN}\s*)?(\d+(?:\.\d+)?)",
        low,
    )
    if m_rev:
        cname = clean_customer_name(m_rev.group(1))
        amount = float(m_rev.group(2))
        if cname:
            return ParsedIntent(
                intent="ledger_debit",
                raw_text=raw_text,
                entry_type="debit",
                customer_name=cname,
                amount=amount,
            )

    # Debt keyword present but no explicit numeric amount -> request clarification
    if not re.search(r"\d", low):
        prefix = re.split(DEBT_KW_PATTERN, low, maxsplit=1)[0]
        cname = clean_customer_name(prefix) or None
        return ParsedIntent(
            intent="ledger_debit",
            raw_text=raw_text,
            entry_type="debit",
            customer_name=cname,
            amount=None,
            needs_clarification=True,
            clarification_reason="missing_amount",
        )

    return None


def parse_hinglish_command(text: str) -> ParsedIntent:
    """
    Parses a Hindi / Hinglish / English command into a structured ParsedIntent.
    """
    raw = (text or "").strip()
    low = raw.lower()

    if not low:
        return ParsedIntent(intent="unknown", raw_text=raw)

    # 1. Total sales query
    if any(phrase in low for phrase in TOTAL_SALES_PHRASES):
        return ParsedIntent(intent="total_sales_query", raw_text=raw)

    # 2. Low stock query
    if any(phrase in low for phrase in LOW_STOCK_PHRASES):
        return ParsedIntent(intent="low_stock_query", raw_text=raw)

    # 3. Payment / credit (checked strictly before debt so 'jama' never maps to debit)
    payment = _parse_payment_credit(low, raw)
    if payment is not None:
        return payment

    # 4. Debt / udhaari
    debt = _parse_debt_debit(low, raw)
    if debt is not None:
        return debt

    # 5. Inventory stock update
    stock_upd = _parse_stock_update(low, raw)
    if stock_upd is not None:
        return stock_upd

    # 6. Inventory stock query
    if any(phrase in low for phrase in STOCK_QUERY_PHRASES):
        return ParsedIntent(intent="stock_query", raw_text=raw, product_name=raw)

    # 7. Customer balance query
    if any(re.search(rf"\b{w}\b", low) for w in BALANCE_QUERY_WORDS):
        cleaned = low
        for token in (
            "how much",
            "does",
            "have",
            "balance",
            "khata",
            "hisab",
            "kitna",
            "hai",
            "batao",
            "ka",
            "ki",
            "ke",
        ):
            cleaned = re.sub(rf"\b{re.escape(token)}\b", " ", cleaned)
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        return ParsedIntent(
            intent="balance_query",
            raw_text=raw,
            customer_name=cleaned or None,
        )

    return ParsedIntent(intent="unknown", raw_text=raw)
