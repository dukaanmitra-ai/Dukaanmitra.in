"""Security test suite for five-tier RBAC, Firebase ID token verification, and SQLite role constraints in ai-services."""

import asyncio
import base64
import json
import os
import sqlite3
import sys
import time
import unittest
import uuid

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from fastapi import HTTPException

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import app as app_mod  # noqa: E402


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _sign_firebase_token(private_key, claims: dict, project_id: str, kid: str) -> str:
    now_sec = int(time.time())
    header = {"alg": "RS256", "typ": "JWT", "kid": kid}
    payload = {
        "iss": f"https://securetoken.google.com/{project_id}",
        "aud": project_id,
        "iat": now_sec,
        "auth_time": now_sec,
        "exp": now_sec + 3600,
        **claims,
    }
    h_b64 = _b64url(json.dumps(header).encode("utf-8"))
    p_b64 = _b64url(json.dumps(payload).encode("utf-8"))
    sig = private_key.sign(
        f"{h_b64}.{p_b64}".encode("ascii"),
        padding.PKCS1v15(),
        hashes.SHA256(),
    )
    return f"{h_b64}.{p_b64}.{_b64url(sig)}"


class TestAiServicesRbacAuth(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app_mod.init_db()
        cls.private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.public_pem = cls.private_key.public_key().public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        ).decode("utf-8")
        cls.project_id = "dukaanmitra-ai-test"
        cls.kid = "ai-kid-1"

    def setUp(self):
        self._orig_env = {
            "FIREBASE_PROJECT_ID": os.environ.get("FIREBASE_PROJECT_ID"),
            "FIREBASE_PUBLIC_KEYS_JSON": os.environ.get("FIREBASE_PUBLIC_KEYS_JSON"),
            "ALLOW_DEMO_OWNER": os.environ.get("ALLOW_DEMO_OWNER"),
        }
        os.environ["FIREBASE_PROJECT_ID"] = self.project_id
        os.environ["FIREBASE_PUBLIC_KEYS_JSON"] = json.dumps({self.kid: self.public_pem})
        os.environ.pop("ALLOW_DEMO_OWNER", None)

        self.biz_a = f"biz_rbac_a_{uuid.uuid4().hex[:6]}"
        self.biz_b = f"biz_rbac_b_{uuid.uuid4().hex[:6]}"
        self.prod_a = f"prod_rbac_a_{uuid.uuid4().hex[:6]}"
        ts = app_mod.now()
        with app_mod.db() as c:
            c.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_a, "Store A", "retail", "INR", ts))
            c.execute("INSERT INTO businesses VALUES(?,?,?,?,?)", (self.biz_b, "Store B", "retail", "INR", ts))
            c.execute(
                """INSERT INTO products(id,business_id,name,sku,category,unit,quantity,reorder_level,attributes_json,created_at,updated_at)
                   VALUES(?,?,?,?,?,?,10,2,'{}',?,?)""",
                (self.prod_a, self.biz_a, "Maggi", "MAG1", "snacks", "pcs", ts, ts),
            )

    def tearDown(self):
        for k, v in self._orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        with app_mod.db() as c:
            c.execute("DELETE FROM audit_log WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
            c.execute("DELETE FROM pending_actions WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
            c.execute("DELETE FROM stock_movements WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
            c.execute("DELETE FROM knowledge WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
            c.execute("DELETE FROM products WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
            c.execute("DELETE FROM users WHERE business_id IN (?, ?)", (self.biz_a, self.biz_b))
            c.execute("DELETE FROM businesses WHERE id IN (?, ?)", (self.biz_a, self.biz_b))

    def _token(self, claims: dict) -> dict[str, str]:
        tok = _sign_firebase_token(self.private_key, claims, self.project_id, self.kid)
        return {"Authorization": f"Bearer {tok}"}

    def test_01_sqlite_five_tier_role_constraint_and_demo_owner_default_false(self):
        with app_mod.db() as c:
            # ALLOW_DEMO_OWNER unset -> role_for refuses anonymous actor_id with 401
            with self.assertRaises(HTTPException) as ctx:
                app_mod.role_for(c, self.biz_a, None)
            self.assertEqual(ctx.exception.status_code, 401)

            # Legacy roles rejected by SQLite CHECK constraint
            for legacy in ("owner", "manager", "staff", "viewer"):
                with self.assertRaises(sqlite3.IntegrityError):
                    c.execute(
                        "INSERT INTO users VALUES(?,?,?,?,?)",
                        (f"u_{legacy}_{uuid.uuid4().hex[:4]}", self.biz_a, "Legacy", legacy, app_mod.now()),
                    )

            # All 5 canonical roles accepted
            for canonical in ("super_admin", "sales_rep", "delivery_lead", "finance", "client"):
                c.execute(
                    "INSERT INTO users VALUES(?,?,?,?,?)",
                    (f"u_{canonical}_{uuid.uuid4().hex[:4]}", self.biz_a, canonical, canonical, app_mod.now()),
                )

    def test_02_unauthenticated_expired_revoked_and_tampered_tokens_return_401(self):
        async def _run():
            transport = httpx.ASGITransport(app=app_mod.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                # Public health & templates remain accessible
                self.assertEqual((await client.get("/api/health")).status_code, 200)
                self.assertEqual((await client.get("/api/templates")).status_code, 200)

                # Protected endpoints reject unauthenticated callers with 401
                protected_calls = [
                    client.post("/api/businesses", json={"name": "Unauth", "kind": "retail"}),
                    client.get(f"/api/businesses/{self.biz_a}"),
                    client.get(f"/api/businesses/{self.biz_a}/products"),
                    client.post(f"/api/businesses/{self.biz_a}/products", json={"name": "Soap"}),
                    client.post(
                        f"/api/businesses/{self.biz_a}/stock-movements",
                        json={"product_id": self.prod_a, "delta": 5},
                    ),
                    client.get(f"/api/businesses/{self.biz_a}/summary"),
                    client.post(f"/api/businesses/{self.biz_a}/knowledge", json={"title": "T", "body": "B"}),
                    client.get(f"/api/businesses/{self.biz_a}/knowledge"),
                    client.get(f"/api/businesses/{self.biz_a}/audit"),
                    client.post("/api/agent/command", json={"business_id": self.biz_a, "command": "low stock"}),
                    client.post("/api/uploads", files={"file": ("a.txt", b"hello", "text/plain")}),
                    client.post("/api/whatsapp/send", json={"to": "919999999999", "message": "hi"}),
                ]
                for coro in protected_calls:
                    resp = await coro
                    self.assertEqual(resp.status_code, 401)

                # Expired token -> 401
                expired_headers = self._token(
                    {"sub": "u1", "role": "client", "tenantIds": [self.biz_a], "exp": int(time.time()) - 60}
                )
                self.assertEqual(
                    (await client.get(f"/api/businesses/{self.biz_a}", headers=expired_headers)).status_code,
                    401,
                )

                # Revoked session -> 401
                revoked_headers = self._token(
                    {
                        "sub": "u1",
                        "role": "client",
                        "tenantIds": [self.biz_a],
                        "auth_time": int(time.time()) - 120,
                        "sessionRevokedAt": int(time.time()) - 10,
                    }
                )
                self.assertEqual(
                    (await client.get(f"/api/businesses/{self.biz_a}", headers=revoked_headers)).status_code,
                    401,
                )

                # Tampered signature -> 401
                good_hdr = self._token({"sub": "u1", "role": "client", "tenantIds": [self.biz_a]})
                tampered_hdr = {"Authorization": good_hdr["Authorization"][:-4] + "AAAA"}
                self.assertEqual(
                    (await client.get(f"/api/businesses/{self.biz_a}", headers=tampered_hdr)).status_code,
                    401,
                )

        asyncio.run(_run())

    def test_03_five_tier_rbac_and_cross_tenant_isolation(self):
        async def _run():
            transport = httpx.ASGITransport(app=app_mod.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                # delivery_lead: can update stock on assigned biz_a, denied on biz_b
                del_hdr = self._token({"sub": "del_1", "role": "delivery_lead", "tenantIds": [self.biz_a]})
                ok_stock = await client.post(
                    f"/api/businesses/{self.biz_a}/stock-movements",
                    headers=del_hdr,
                    json={"product_id": self.prod_a, "delta": 3, "reason": "restock"},
                )
                self.assertEqual(ok_stock.status_code, 200)
                self.assertEqual(ok_stock.json()["quantity"], 13)

                cross_stock = await client.get(f"/api/businesses/{self.biz_b}/products", headers=del_hdr)
                self.assertEqual(cross_stock.status_code, 403)

                # finance: can read audit & summary on assigned biz_a, blocked from stock/product mutations
                fin_hdr = self._token({"sub": "fin_1", "role": "finance", "tenantIds": [self.biz_a]})
                self.assertEqual(
                    (await client.get(f"/api/businesses/{self.biz_a}/audit", headers=fin_hdr)).status_code,
                    200,
                )
                self.assertEqual(
                    (
                        await client.post(
                            f"/api/businesses/{self.biz_a}/stock-movements",
                            headers=fin_hdr,
                            json={"product_id": self.prod_a, "delta": 1},
                        )
                    ).status_code,
                    403,
                )

                # sales_rep: can add knowledge on assigned biz_a, blocked from stock mutation & audit read
                sales_hdr = self._token({"sub": "sales_1", "role": "sales_rep", "tenantIds": [self.biz_a]})
                self.assertEqual(
                    (
                        await client.post(
                            f"/api/businesses/{self.biz_a}/knowledge",
                            headers=sales_hdr,
                            json={"title": "Hours", "body": "9am-9pm"},
                        )
                    ).status_code,
                    200,
                )
                self.assertEqual(
                    (await client.get(f"/api/businesses/{self.biz_a}/audit", headers=sales_hdr)).status_code,
                    403,
                )
                self.assertEqual(
                    (
                        await client.post(
                            f"/api/businesses/{self.biz_a}/stock-movements",
                            headers=sales_hdr,
                            json={"product_id": self.prod_a, "delta": 1},
                        )
                    ).status_code,
                    403,
                )

                # super_admin: cross-tenant access permitted
                admin_hdr = self._token({"sub": "admin_1", "role": "super_admin"})
                self.assertEqual(
                    (await client.get(f"/api/businesses/{self.biz_b}", headers=admin_hdr)).status_code,
                    200,
                )

        asyncio.run(_run())


if __name__ == "__main__":
    unittest.main()
