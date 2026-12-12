"""
DukaanMitra MCP Tool Gateway & Agent Interface
Implements standard Model Context Protocol (MCP) typed tools with Zero Trust tenant scoping,
policy checks, and maker-checker approval controls.
"""
import json, sqlite3, uuid
from typing import Dict, Any, Optional
from datetime import datetime, timezone
from compliance_rules import validate_gstin, calculate_gst_breakdown, match_gstr2b, get_compliance_calendar
from shared_runtime import DEFAULT_DB_PATH, SecurityPolicyException, open_db
from superintelligence import (
    AuthContext,
    verify_token,
    verify_shop_membership,
    require_role,
)

DB_PATH = DEFAULT_DB_PATH

STATUTORY_READ_ONLY_TOOLS = {"get_compliance_deadlines"}
CORE_BRAIN_TOOLS = {"get_magic_insights", "record_voice_transaction", "get_supplier_mandi_arbitrage"}
MUTATING_STAFF_ROLES = {"owner", "manager", "staff", "admin"}
APPROVER_ROLES = {"owner", "manager", "admin"}

def get_db():
    return open_db(DB_PATH)

def resolve_mcp_auth_context(conn: sqlite3.Connection, auth_header: Optional[str]) -> AuthContext:
    """Authenticates either a shared HS256 JWT or a DB-backed Bearer token."""
    if not auth_header or not auth_header.startswith("Bearer "):
        raise SecurityPolicyException(401, "Invalid or missing Bearer token")
    token = auth_header.split(" ", 1)[1].strip()
    if not token:
        raise SecurityPolicyException(401, "Invalid or missing Bearer token")
    if token.count(".") == 2:
        from auth import verify_access_token
        try:
            claims = verify_access_token(token)
        except Exception:
            raise SecurityPolicyException(401, "Invalid or expired JWT token")
        ctx = AuthContext(user_id=claims.sub, business_id=claims.tenant_id, role=claims.role)
        setattr(ctx, "is_jwt", True)
        return ctx
    return verify_token(conn, auth_header)

def _resolve_authorized_tenant(
    conn: sqlite3.Connection,
    auth_ctx: AuthContext,
    requested_tenant_id: Optional[str],
) -> str:
    if getattr(auth_ctx, "is_jwt", False):
        target_shop = requested_tenant_id or auth_ctx.business_id
        if not target_shop:
            raise SecurityPolicyException(403, "Access denied: Missing tenant scope")
        if auth_ctx.role != "admin" and target_shop != auth_ctx.business_id:
            raise SecurityPolicyException(403, f"Access denied: User is not authorized for shop '{target_shop}'")
        return target_shop
    return verify_shop_membership(conn, auth_ctx, requested_tenant_id)

def verify_tenant_access(
    conn: sqlite3.Connection,
    auth_ctx: Optional[AuthContext],
    requested_tenant_id: Optional[str] = None,
    allowed_roles: Optional[set] = None,
) -> str:
    if auth_ctx is None:
        raise SecurityPolicyException(401, "Authentication required: Missing authenticated context.")
    tenant_id = verify_shop_membership(conn, auth_ctx, requested_tenant_id)
    if allowed_roles is not None:
        require_role(auth_ctx, allowed_roles)
    return tenant_id

# ==============================================================================
# MCP Tool Registry & Declarations
# ==============================================================================

MCP_TOOL_DEFINITIONS = [
    {
        "name": "get_inventory_summary",
        "description": "Returns current inventory levels, items below reorder threshold, and total valuation for an authorized tenant.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "description": "Tenant/Business ID"},
                "low_stock_only": {"type": "boolean", "default": False}
            },
            "required": ["tenant_id"]
        }
    },
    {
        "name": "detect_stockout_risk",
        "description": "Calculates stockout risks based on current inventory, safety stock, and recent sales velocity.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "description": "Tenant/Business ID"}
            },
            "required": ["tenant_id"]
        }
    },
    {
        "name": "create_purchase_order_draft",
        "description": "Prepares a draft purchase order (Level 3 Prepare). Does NOT finalize or disburse funds.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string", "description": "Tenant/Business ID"},
                "supplier_name": {"type": "string"},
                "items": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "product_id": {"type": "string"},
                            "quantity": {"type": "number"},
                            "unit_cost": {"type": "number"}
                        },
                        "required": ["product_id", "quantity", "unit_cost"]
                    }
                },
                "notes": {"type": "string"}
            },
            "required": ["tenant_id", "supplier_name", "items"]
        }
    },
    {
        "name": "approve_purchase_order",
        "description": "Maker-checker approval: Authorizes or rejects a draft purchase order. Restricted to owner or manager (derived from authenticated Bearer token).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string"},
                "order_id": {"type": "string"},
                "action": {"type": "string", "enum": ["approve", "reject"]}
            },
            "required": ["tenant_id", "order_id", "action"]
        }
    },
    {
        "name": "validate_gst_invoice",
        "description": "Validates GST invoice data, GSTIN format, tax calculation (CGST/SGST vs IGST), and mandatory tax rules.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string"},
                "supplier_gstin": {"type": "string"},
                "recipient_gstin": {"type": "string"},
                "taxable_value": {"type": "number"},
                "gst_rate": {"type": "number"}
            },
            "required": ["tenant_id", "supplier_gstin", "recipient_gstin", "taxable_value", "gst_rate"]
        }
    },
    {
        "name": "reconcile_gstr2b",
        "description": "Performs automated reconciliation between purchase register and GSTR-2B ITC download.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "tenant_id": {"type": "string"},
                "purchase_register": {"type": "array"},
                "gstr2b_records": {"type": "array"}
            },
            "required": ["tenant_id", "purchase_register", "gstr2b_records"]
        }
    },
    {
        "name": "get_compliance_deadlines",
        "description": "Returns upcoming statutory deadlines for GST, Advance Tax, and Direct Taxes.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "financial_year": {"type": "string", "default": "2026-27"}
            }
        }
    }
]

# ==============================================================================
# MCP Tool Execution Functions
# ==============================================================================

def validate_gst_invoice_data(arguments: Dict[str, Any]) -> Dict[str, Any]:
    s_val = validate_gstin(arguments["supplier_gstin"])
    r_val = validate_gstin(arguments["recipient_gstin"])
    if not s_val["valid"]:
        return {"valid": False, "error": f"Supplier GSTIN error: {s_val['error']}"}
    if not r_val["valid"]:
        return {"valid": False, "error": f"Recipient GSTIN error: {r_val['error']}"}

    breakdown = calculate_gst_breakdown(
        supplier_state_code=s_val["state_code"],
        recipient_state_code=r_val["state_code"],
        taxable_value=arguments["taxable_value"],
        rate_percent=arguments["gst_rate"]
    )
    return {
        "valid": True,
        "supplier": s_val,
        "recipient": r_val,
        "tax_breakdown": breakdown
    }


def _execute_core_brain_tool(
    conn: sqlite3.Connection,
    tool_name: str,
    arguments: Dict[str, Any],
    auth_ctx: AuthContext,
) -> Dict[str, Any]:
    import core_brain

    tenant_id = _resolve_authorized_tenant(conn, auth_ctx, arguments.get("tenant_id"))

    if tool_name == "get_magic_insights":
        reorders = core_brain.CoreBrainEngine.detect_urgent_reorders(conn, tenant_id)
        freqs = core_brain.CoreBrainEngine.calculate_customer_frequencies(conn, tenant_id)
        missed = core_brain.CoreBrainEngine.detect_missed_customers(freqs)
        offers = core_brain.CoreBrainEngine.generate_ready_offers(missed, "DukaanMitra Store")
        return {
            "urgent_reorders": reorders,
            "missed_customers": missed,
            "ready_offers": offers,
        }
    elif tool_name == "record_voice_transaction":
        require_role(auth_ctx, MUTATING_STAFF_ROLES)
        voice_text = arguments.get("voice_text", "")
        res = core_brain.VoiceBookkeepingParser.parse_speech_command(
            conn, tenant_id, voice_text, actor_id=auth_ctx.user_id
        )
        if res.get("type") == "business_not_found":
            return res
        now_iso = datetime.now(timezone.utc).isoformat()
        conn.execute(
            "INSERT INTO audit_log (id, business_id, actor_id, action, entity_type, entity_id, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                f"aud_{uuid.uuid4().hex}",
                tenant_id,
                auth_ctx.user_id,
                "VOICE_TRANSACTION_RECORDED",
                "voice_transaction",
                None,
                json.dumps({"action": res.get("action"), "voice_text": voice_text, "role": auth_ctx.role}, ensure_ascii=False),
                now_iso,
            ),
        )
        conn.commit()
        return res
    elif tool_name == "get_supplier_mandi_arbitrage":
        return core_brain.SupplierRateAnalyzer.analyze_margins_and_savings(conn, tenant_id)
    else:
        raise ValueError(f"Unknown Core Brain MCP tool: {tool_name}")


def execute_mcp_tool(
    tool_name: str,
    arguments: Dict[str, Any],
    auth_ctx: Optional[AuthContext] = None,
    caller_tenant_id: Optional[str] = None,
    caller_role: Optional[str] = None,
    caller_id: Optional[str] = None,
) -> Dict[str, Any]:
    if tool_name in STATUTORY_READ_ONLY_TOOLS:
        fy = arguments.get("financial_year", "2026-27")
        calendar = get_compliance_calendar(fy)
        return {"financial_year": fy, "obligations": calendar}

    if auth_ctx is None and caller_tenant_id and caller_role:
        auth_ctx = AuthContext(
            user_id=caller_id or "jwt_caller",
            business_id=caller_tenant_id,
            role=caller_role,
        )
        setattr(auth_ctx, "is_jwt", True)

    if auth_ctx is None:
        raise SecurityPolicyException(401, "Authentication required: Missing authenticated context.")

    with get_db() as conn:
        if tool_name in CORE_BRAIN_TOOLS:
            return _execute_core_brain_tool(conn, tool_name, arguments, auth_ctx)

        tenant_id = _resolve_authorized_tenant(conn, auth_ctx, arguments.get("tenant_id"))

        if tool_name == "get_inventory_summary":
            low_only = arguments.get("low_stock_only", False)
            query = "SELECT * FROM products WHERE business_id=?"
            if low_only:
                query += " AND quantity <= reorder_level"
            rows = conn.execute(query, (tenant_id,)).fetchall()
            products = [dict(r) for r in rows]
            total_items = len(products)
            total_valuation = sum((p["quantity"] * (p["cost_price"] or 0)) for p in products)
            return {
                "tenant_id": tenant_id,
                "total_products": total_items,
                "total_valuation": round(total_valuation, 2),
                "products": products
            }

        elif tool_name == "detect_stockout_risk":
            rows = conn.execute(
                "SELECT id, name, sku, quantity, reorder_level, cost_price, selling_price FROM products WHERE business_id=? AND quantity <= reorder_level",
                (tenant_id,)
            ).fetchall()
            risks = []
            for r in rows:
                p = dict(r)
                shortfall = max(0, p["reorder_level"] - p["quantity"])
                risks.append({
                    "product_id": p["id"],
                    "product_name": p["name"],
                    "sku": p["sku"],
                    "current_stock": p["quantity"],
                    "reorder_level": p["reorder_level"],
                    "shortfall": shortfall,
                    "recommended_reorder_qty": shortfall + (p["reorder_level"] * 2),
                    "evidence": f"Current stock ({p['quantity']}) has reached or fallen below safety stock ({p['reorder_level']})."
                })
            return {
                "tenant_id": tenant_id,
                "at_risk_count": len(risks),
                "items_at_risk": risks
            }

        elif tool_name == "create_purchase_order_draft":
            require_role(auth_ctx, MUTATING_STAFF_ROLES)
            supplier = arguments["supplier_name"]
            items = arguments["items"]
            total_amount = sum(float(i["quantity"]) * float(i["unit_cost"]) for i in items)
            po_id = f"po_{uuid.uuid4().hex[:12]}"
            now_iso = datetime.now(timezone.utc).isoformat()

            conn.execute(
                """INSERT INTO purchase_orders (id, business_id, supplier_name, items_json, total_amount, status, created_at)
                   VALUES (?, ?, ?, ?, ?, 'draft', ?)""",
                (po_id, tenant_id, supplier, json.dumps(items), total_amount, now_iso)
            )
            # Log audit with server-verified actor_id
            conn.execute(
                "INSERT INTO audit_log (id, business_id, actor_id, action, entity_type, entity_id, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (f"aud_{uuid.uuid4().hex}", tenant_id, auth_ctx.user_id, "PO_DRAFT_CREATED", "purchase_order", po_id, json.dumps({"total": total_amount, "supplier": supplier}), now_iso)
            )
            conn.commit()
            return {
                "order_id": po_id,
                "tenant_id": tenant_id,
                "status": "draft",
                "supplier_name": supplier,
                "total_amount": round(total_amount, 2),
                "items_count": len(items),
                "message": "Draft purchase order created. Requires authorized owner/manager approval before execution."
            }

        elif tool_name == "approve_purchase_order":
            require_role(auth_ctx, APPROVER_ROLES)
            order_id = arguments["order_id"]
            action = arguments["action"]
            if action not in ("approve", "reject"):
                raise ValueError(f"Invalid action '{action}'. Expected 'approve' or 'reject'.")
            role = auth_ctx.role

            row = conn.execute("SELECT * FROM purchase_orders WHERE id=? AND business_id=?", (order_id, tenant_id)).fetchone()
            if not row:
                return {"success": False, "error": f"Purchase order '{order_id}' not found."}

            new_status = "approved" if action == "approve" else "rejected"
            conn.execute("UPDATE purchase_orders SET status=? WHERE id=? AND business_id=?", (new_status, order_id, tenant_id))
            now_iso = datetime.now(timezone.utc).isoformat()
            conn.execute(
                "INSERT INTO audit_log (id, business_id, actor_id, action, entity_type, entity_id, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (f"aud_{uuid.uuid4().hex}", tenant_id, auth_ctx.user_id, f"PO_{new_status.upper()}", "purchase_order", order_id, json.dumps({"role": role, "approver_id": auth_ctx.user_id}), now_iso)
            )
            conn.commit()
            return {
                "success": True,
                "order_id": order_id,
                "status": new_status,
                "approved_by_role": role,
                "approved_by": auth_ctx.user_id,
            }

        elif tool_name == "validate_gst_invoice":
            return validate_gst_invoice_data(arguments)

        elif tool_name == "reconcile_gstr2b":
            pr = arguments.get("purchase_register", [])
            g2b = arguments.get("gstr2b_records", [])
            result = match_gstr2b(pr, g2b)
            return result

        else:
            raise ValueError(f"Unknown MCP tool: {tool_name}")


# ==============================================================================
# Model Context Protocol (MCP) Router & AI Plugin Gateway
# ==============================================================================

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel
from auth import AuthClaims, get_current_user, require_roles, require_tenant_access

mcp_router = APIRouter(tags=["Model Context Protocol (MCP) & External AI Integration"])

class McpToolCallRequest(BaseModel):
    tool_name: str
    arguments: Dict[str, Any] = {}

class McpListToolsRequest(BaseModel):
    cursor: Optional[str] = None

@mcp_router.get("/.well-known/ai-plugin.json")
def get_ai_plugin_manifest():
    """Manifest for ChatGPT Custom Actions, Gemini Extensions, and Claude MCP Connect."""
    return {
        "schema_version": "v1",
        "name_for_human": "DukaanMitra AI Business OS",
        "name_for_model": "dukaanmitra_business_os",
        "description_for_human": "Manage retail store inventory, record Udhaar Khata, and run WhatsApp marketing using DukaanMitra.",
        "description_for_model": "Plugin and MCP toolset allowing users to manage MSME retail shops. Supports checking stockouts, recording voice/text Khata udhaar, running supplier Mandi price arbitrage, and sending WhatsApp offers via DukaanMitra.",
        "auth": {
            "type": "user_http",
            "authorization_type": "bearer"
        },
        "api": {
            "type": "openapi",
            "url": "https://api.dukaanmitra.in/openapi.json"
        },
        "logo_url": "https://dukaanmitra.in/logo.svg",
        "contact_email": "support@dukaanmitra.in",
        "legal_info_url": "https://dukaanmitra.in/terms"
    }

@mcp_router.post("/api/v1/mcp/tools/list")
@mcp_router.get("/api/v1/mcp/tools/list")
def list_mcp_tools():
    """Returns available Model Context Protocol (MCP) tools for external LLM grounding."""
    extended_tools = list(MCP_TOOL_DEFINITIONS)
    extended_tools.extend([
        {
            "name": "get_magic_insights",
            "description": "The 'Magic Button' (Aaj ki AI Insights). Returns low stock reorders, missed regular customers, and Hinglish WhatsApp ready offers.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tenant_id": {"type": "string", "description": "Business ID of the shop"}
                },
                "required": ["tenant_id"]
            }
        },
        {
            "name": "record_voice_transaction",
            "description": "Processes voice or text bookkeeping command (e.g. 'Mishra ji ne 5kg daal udhaar li' or 'Sharma ji ne 500 jama kiye') and updates digital ledger.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tenant_id": {"type": "string", "description": "Business ID of the shop"},
                    "voice_text": {"type": "string", "description": "Hindi or Hinglish natural speech command"}
                },
                "required": ["tenant_id", "voice_text"]
            }
        },
        {
            "name": "get_supplier_mandi_arbitrage",
            "description": "Compares shop's current purchase costs against local Mandi wholesale benchmark rates to identify margin savings.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tenant_id": {"type": "string", "description": "Business ID of the shop"}
                },
                "required": ["tenant_id"]
            }
        }
    ])
    return {
        "tools": extended_tools,
        "protocolVersion": "2024-11-05",
        "serverInfo": {
            "name": "dukaanmitra-mcp-gateway",
            "version": "1.0.0"
        }
    }

@mcp_router.post("/api/v1/mcp/tools/call")
def call_mcp_tool(body: McpToolCallRequest, authorization: Optional[str] = Header(default=None)):
    """Executes a tool call submitted by Gemini, ChatGPT, Claude or Antigravity."""
    try:
        with get_db() as conn:
            auth_ctx = resolve_mcp_auth_context(conn, authorization)

        res = execute_mcp_tool(body.tool_name, body.arguments, auth_ctx=auth_ctx)
        if body.tool_name == "record_voice_transaction":
            if res.get("type") == "business_not_found":
                return {
                    "isError": True,
                    "content": [{"type": "text", "text": res.get("reply") or res.get("message", "Business not found"), "details": res}],
                }
            return {
                "content": [{
                    "type": "text",
                    "text": res.get("reply") or res.get("message", ""),
                    "details": res,
                }]
            }
        return {
            "content": [{
                "type": "text",
                "text": json.dumps(res, ensure_ascii=False)
            }]
        }
    except SecurityPolicyException as spe:
        raise HTTPException(status_code=spe.code, detail=spe.message)
    except HTTPException:
        raise
    except Exception as e:
        return {
            "isError": True,
            "content": [{"type": "text", "text": f"MCP execution error: {str(e)}"}]
        }
