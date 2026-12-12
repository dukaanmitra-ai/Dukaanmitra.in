"""
DukaanMitra.in Platform, Public Verification, Merchant Access & AI WhatsApp Bot Test Suite
Verifies:
1. Domain Discovery & Corporate Credential Verification
2. Public Merchant Verification & Trust Badges
3. Self-Serve Phone/OTP Onboarding & Instant Provisioning
4. PWA Manifest & Offline Service Worker Assets
5. AI-Driven WhatsApp Bot Gateway with Interactive Maker-Checker Flow
6. Nginx Reverse Proxy Architecture
"""
import unittest, os, sys, sqlite3, json, uuid
from unittest.mock import patch
from datetime import datetime, timezone, timedelta
from fastapi import HTTPException
from starlette.requests import Request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app, superintelligence, dukaanmitra_platform
from dukaanmitra_platform import (
    PublicVerificationService, AccessService, WhatsAppAiBotGateway,
    MerchantProvisionIn, OtpRequestIn, OtpVerifyIn, init_platform_db, utc_now,
    WhatsAppAdminDevConsoleService, otp_rate_limiter
)

class TestDukaanMitraInPlatform(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        app.init_db()
        superintelligence.init_superintelligence_db(app.DB_PATH)
        init_platform_db(app.DB_PATH)

    def setUp(self):
        self.conn = sqlite3.connect(app.DB_PATH)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")
        otp_rate_limiter.reset()

    def tearDown(self):
        self.conn.close()

    def _request_otp_oob(self, phone: str):
        captured = {}
        def _fake_send(target_phone: str, otp_code: str) -> str:
            captured["phone"] = target_phone
            captured["otp"] = otp_code
            return "mock_sms"
        with patch.object(AccessService, "send_otp", side_effect=_fake_send):
            res = AccessService.request_otp(self.conn, phone)
        self.assertNotIn("dev_otp", res)
        self.assertIn("otp", captured)
        return res, captured["otp"]

    def _verify_phone_for_provision(self, phone: str) -> str:
        _, otp_code = self._request_otp_oob(phone)
        verify_res = AccessService.verify_otp(self.conn, phone, otp_code)
        self.assertTrue(verify_res["verified"])
        return verify_res["verification_token"]

    # 1. Corporate Verification & Canonical Domain
    def test_01_corporate_verification_record(self):
        rec = PublicVerificationService.get_corporate_verification_record(self.conn)
        self.assertTrue(rec["verified"])
        self.assertEqual(rec["domain"], "dukaanmitra.in")
        self.assertEqual(rec["corporate_profile"]["cin"], "U72900DL2026PTC998877")
        self.assertEqual(rec["corporate_profile"]["gstin"], "07AAAAA0000A1Z5")
        self.assertTrue(rec["certificate_hash"].startswith("SHA256:"))
        self.assertTrue(rec["statutory_compliance"]["mca_cin_valid"])

    # 2. Public Merchant Verification
    def test_02_public_merchant_verification(self):
        # Ensure at least one verified shop
        self.conn.execute("INSERT OR REPLACE INTO businesses VALUES ('biz_test_verify', 'Kirana Central', 'kirana', 'INR', ?)", (utc_now(),))
        self.conn.commit()

        res = PublicVerificationService.verify_merchant(self.conn, "Kirana Central")
        self.assertTrue(res["verified"])
        self.assertIn("trust_badge", res)
        self.assertTrue(res["trust_badge"].startswith("DM-TRUST-"))
        self.assertEqual(res["merchant"]["trust_status"], "CERTIFIED_RETAIL_PARTNER")

        # Unknown shop
        unknown = PublicVerificationService.verify_merchant(self.conn, "NonExistentStoreXYZ")
        self.assertFalse(unknown["verified"])
        self.assertIn("No certified DukaanMitra merchant found", unknown["message"])

    # 3. Merchant Access, OTP & Instant Provisioning
    def test_03_merchant_otp_request_and_verify(self):
        phone = f"+91987{uuid.uuid4().int % 10_000_000:07d}"
        req_res, otp_code = self._request_otp_oob(phone)
        self.assertTrue(req_res["success"])
        self.assertNotIn("dev_otp", req_res)

        # Wrong OTP rejection
        wrong_otp = "000000" if otp_code != "000000" else "111111"
        with self.assertRaises(HTTPException) as ctx:
            AccessService.verify_otp(self.conn, phone, wrong_otp)
        self.assertEqual(ctx.exception.status_code, 400)

        # Correct OTP verification
        verify_res = AccessService.verify_otp(self.conn, phone, otp_code)
        self.assertTrue(verify_res["verified"])
        self.assertTrue(verify_res.get("verification_token"))

    def test_04_instant_merchant_provisioning(self):
        phone = f"+91986{uuid.uuid4().int % 10_000_000:07d}"
        verification_token = self._verify_phone_for_provision(phone)

        prov_req = MerchantProvisionIn(
            phone=phone,
            shop_name="Balaji Medical Store",
            owner_name="Balaji Rao",
            business_kind="pharmacy",
            verification_token=verification_token,
        )
        prov_res = AccessService.provision_merchant_shop(self.conn, prov_req)
        
        self.assertTrue(prov_res["success"])
        self.assertTrue(prov_res["business_id"].startswith("biz_"))
        self.assertTrue(prov_res["api_key"].startswith("dm_live_"))
        self.assertIn("dukaanmitra.in", prov_res["app_url"])

        cur = self.conn.cursor()
        products = cur.execute("SELECT * FROM products WHERE business_id=?", (prov_res["business_id"],)).fetchall()
        self.assertGreaterEqual(len(products), 2)

    # 4. PWA Assets (manifest.json & sw.js)
    def test_05_pwa_assets_and_manifest(self):
        static_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "static")
        manifest_path = os.path.join(static_dir, "manifest.json")
        sw_path = os.path.join(static_dir, "sw.js")

        self.assertTrue(os.path.exists(manifest_path), "manifest.json must exist")
        self.assertTrue(os.path.exists(sw_path), "sw.js must exist")

        with open(manifest_path, "r", encoding="utf-8-sig") as f:
            manifest = json.load(f)
        self.assertEqual(manifest["display"], "standalone")
        self.assertEqual(manifest["theme_color"], "#1068eb")
        self.assertIn("DukaanMitra", manifest["short_name"])

        with open(sw_path, "r", encoding="utf-8-sig") as f:
            sw_code = f.read()
        self.assertIn("addEventListener('install'", sw_code)
        self.assertIn("addEventListener('fetch'", sw_code)

    # 5. AI-Driven WhatsApp Bot Gateway with Interactive Maker-Checker
    def test_06_whatsapp_ai_bot_interactive_ledger_write(self):
        phone = f"+91985{uuid.uuid4().int % 10_000_000:07d}"
        verification_token = self._verify_phone_for_provision(phone)
        prov = AccessService.provision_merchant_shop(self.conn, MerchantProvisionIn(
            phone=phone,
            shop_name="Kisan Kirana WhatsApp",
            owner_name="Kisan Lal",
            business_kind="kirana",
            verification_token=verification_token,
        ))
        biz_id = prov["business_id"]

        # Seed customer
        self.conn.execute("INSERT OR REPLACE INTO customers (id, business_id, name, phone, current_balance, created_at, updated_at) VALUES ('cust_wa_1', ?, 'Ramesh Kumar', '9876500000', 0.0, ?, ?)",
                          (biz_id, utc_now(), utc_now()))
        self.conn.commit()

        # Step A: Inbound natural language command via WhatsApp
        msg1 = "Ramesh Kumar ki 500 udhari likho"
        res1 = WhatsAppAiBotGateway.process_incoming_whatsapp_message(self.conn, phone, msg1)
        
        self.assertEqual(res1["status"], "proposal_created")
        self.assertIn("500", res1["whatsapp_reply"])
        self.assertIn("1", res1["whatsapp_reply"])

        # Verify proposal exists in database
        cur = self.conn.cursor()
        prop = cur.execute("SELECT * FROM proposals WHERE id=?", (res1["proposal_id"],)).fetchone()
        self.assertIsNotNone(prop)
        self.assertEqual(prop["status"], "pending_approval")

        # Step B: Owner self-confirmation via WhatsApp is blocked (403 -> status error), proposal stays pending
        res2 = WhatsAppAiBotGateway.process_incoming_whatsapp_message(self.conn, phone, "1")
        self.assertEqual(res2["status"], "error")
        still_pending = cur.execute("SELECT status FROM proposals WHERE id=?", (res1["proposal_id"],)).fetchone()
        self.assertEqual(still_pending["status"], "pending_approval")
        cust_before = cur.execute("SELECT current_balance FROM customers WHERE id='cust_wa_1'").fetchone()
        self.assertEqual(cust_before["current_balance"], 0.0)

        # Step C: Distinct finance approver approves via ProposalEngine.approve
        from superintelligence import ProposalEngine, AuthContext
        fin_ctx = AuthContext(user_id="fin_reviewer_wa", business_id=biz_id, role="finance")
        approve_res = ProposalEngine.approve(self.conn, res1["proposal_id"], fin_ctx)
        self.conn.commit()
        self.assertEqual(approve_res["status"], "approved")

        # Verify ledger updated atomically
        updated_prop = cur.execute("SELECT status FROM proposals WHERE id=?", (res1["proposal_id"],)).fetchone()
        self.assertEqual(updated_prop["status"], "approved")

        cust = cur.execute("SELECT current_balance FROM customers WHERE id='cust_wa_1'").fetchone()
        self.assertEqual(cust["current_balance"], 500.0)

    def test_07_whatsapp_ai_bot_query_and_rejection(self):
        phone = f"+91984{uuid.uuid4().int % 10_000_000:07d}"
        verification_token = self._verify_phone_for_provision(phone)
        prov = AccessService.provision_merchant_shop(self.conn, MerchantProvisionIn(
            phone=phone,
            shop_name="Ganesh Store WhatsApp",
            owner_name="Ganesh",
            business_kind="kirana",
            verification_token=verification_token,
        ))
        biz_id = prov["business_id"]

        self.conn.execute("INSERT OR REPLACE INTO customers (id, business_id, name, phone, current_balance, created_at, updated_at) VALUES ('cust_wa_2', ?, 'Ramesh Kumar', '9876500000', 0.0, ?, ?)",
                          (biz_id, utc_now(), utc_now()))
        self.conn.commit()

        # 1. Total sales report query
        res_query = WhatsAppAiBotGateway.process_incoming_whatsapp_message(self.conn, phone, "aaj ki total sales batao")
        self.assertEqual(res_query["status"], "answered")
        self.assertIn("sales", res_query["whatsapp_reply"].lower())

        # 2. Proposal rejection test
        msg_prop = "Ramesh Kumar ki 200 udhari likho"
        res_prop = WhatsAppAiBotGateway.process_incoming_whatsapp_message(self.conn, phone, msg_prop)
        self.assertEqual(res_prop["status"], "proposal_created")

        # Owner cannot reject via ProposalEngine.reject (403); finance reviewer can reject
        from superintelligence import ProposalEngine, AuthContext, SecurityPolicyException
        with self.assertRaises(SecurityPolicyException) as ctx:
            WhatsAppAiBotGateway.process_incoming_whatsapp_message(self.conn, phone, "2")
        self.assertEqual(ctx.exception.code, 403)

        fin_ctx = AuthContext(user_id="fin_rejector_wa", business_id=biz_id, role="finance")
        res_reject = ProposalEngine.reject(self.conn, res_prop["proposal_id"], fin_ctx, reason="Rejected by finance")
        self.assertEqual(res_reject["status"], "rejected")

    # 6. Nginx Configuration Integrity
    def test_08_nginx_configuration_integrity(self):
        repo_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
        nginx_conf = os.path.join(repo_root, "nginx", "dukaanmitra.in.conf")
        self.assertTrue(os.path.exists(nginx_conf), f"nginx/dukaanmitra.in.conf must exist at {nginx_conf}")

        with open(nginx_conf, "r", encoding="utf-8-sig") as f:
            conf = f.read()

        self.assertIn("server_name api.dukaanmitra.in", conf)
        self.assertIn("server_name whatsapp.dukaanmitra.in", conf)
        self.assertIn("proxy_pass http://dukaanmitra_ai_web;", conf)
        self.assertIn("proxy_pass http://dukaanmitra_core_engine;", conf)
        self.assertIn("Strict-Transport-Security", conf)

# 7. WhatsApp Admin Testing Dev Console & Telemetry
    def test_09_whatsapp_admin_dev_console_presets(self):
        presets = WhatsAppAdminDevConsoleService.get_presets()
        self.assertGreaterEqual(len(presets), 5)
        preset_ids = [p["id"] for p in presets]
        self.assertIn("preset_udhaar", preset_ids)
        self.assertIn("preset_maker_checker_approve", preset_ids)
        self.assertIn("preset_maker_checker_reject", preset_ids)

    def test_10_whatsapp_admin_dev_console_simulation_and_reset(self):
        phone = f"+91983{uuid.uuid4().int % 10_000_000:07d}"
        # Seed merchant
        verification_token = self._verify_phone_for_provision(phone)
        AccessService.provision_merchant_shop(self.conn, MerchantProvisionIn(
            phone=phone, shop_name="DevConsole Shop", owner_name="Dev Tester", business_kind="kirana",
            verification_token=verification_token,
        ))
        
        # Test simulate inbound
        sim_res = WhatsAppAdminDevConsoleService.simulate_inbound(self.conn, {
            "phone": phone,
            "message": "10 packet bread stock mein daal do"
        })
        self.assertIn("gateway_result", sim_res)
        self.assertIn("meta_cloud_webhook_payload", sim_res)
        self.assertEqual(sim_res["meta_cloud_webhook_payload"]["object"], "whatsapp_business_account")
        self.assertIn("entry", sim_res["meta_cloud_webhook_payload"])

        # Test session reset
        reset_res = WhatsAppAdminDevConsoleService.reset_session(self.conn, phone)
        self.assertTrue(reset_res["success"])
        sessions = WhatsAppAdminDevConsoleService.list_sessions(self.conn)
        phone_cleaned = "".join([c for c in phone if c.isdigit()])
        active_for_phone = [s for s in sessions if s["phone"] == phone_cleaned]
        self.assertEqual(len(active_for_phone), 0)

    def test_11_whatsapp_admin_dev_console_telemetry(self):
        telemetry = WhatsAppAdminDevConsoleService.get_telemetry(self.conn)
        self.assertIn("total_whatsapp_sessions", telemetry)
        self.assertIn("pending_maker_checker_proposals", telemetry)
        self.assertIn("recent_audit_logs", telemetry)
        self.assertIn("recent_proposals", telemetry)

    # 8. Security Hardening Regression Tests
    def test_12_otp_never_disclosed_and_stored_as_salted_hash(self):
        # Even phones ending in 0000 or containing 998877 must get random 6-digit OTPs and no dev_otp
        phone = "+919988770000"
        req_res, otp_code = self._request_otp_oob(phone)
        self.assertTrue(req_res["success"])
        self.assertNotIn("dev_otp", req_res)
        self.assertRegex(otp_code, r"^\d{6}$")

        row = self.conn.execute("SELECT otp_code FROM otp_verifications WHERE phone=?", (phone,)).fetchone()
        self.assertIsNotNone(row)
        self.assertIn("$", row["otp_code"])
        self.assertNotIn(otp_code, row["otp_code"])

    def test_13_otp_brute_force_lockout_after_5_attempts(self):
        phone = f"+91982{uuid.uuid4().int % 10_000_000:07d}"
        _, otp_code = self._request_otp_oob(phone)
        wrong_otp = "000000" if otp_code != "000000" else "111111"

        for attempt in range(1, 5):
            with self.assertRaises(HTTPException) as ctx:
                AccessService.verify_otp(self.conn, phone, wrong_otp)
            self.assertEqual(ctx.exception.status_code, 400)

        # 5th failed attempt triggers lockout (429)
        with self.assertRaises(HTTPException) as ctx:
            AccessService.verify_otp(self.conn, phone, wrong_otp)
        self.assertEqual(ctx.exception.status_code, 429)

        # Even the correct OTP must now be rejected due to lockout
        with self.assertRaises(HTTPException) as ctx:
            AccessService.verify_otp(self.conn, phone, otp_code)
        self.assertEqual(ctx.exception.status_code, 429)

    def test_14_otp_single_use_and_replay_rejection(self):
        phone = f"+91981{uuid.uuid4().int % 10_000_000:07d}"
        req_res, otp_code = self._request_otp_oob(phone)
        clean_phone = req_res["phone"]

        first = AccessService.verify_otp(self.conn, phone, otp_code)
        self.assertTrue(first["verified"])

        # Row must be deleted immediately after verification
        row = self.conn.execute("SELECT * FROM otp_verifications WHERE phone=?", (clean_phone,)).fetchone()
        self.assertIsNone(row)

        # Replaying the same OTP must fail
        with self.assertRaises(HTTPException) as ctx:
            AccessService.verify_otp(self.conn, phone, otp_code)
        self.assertEqual(ctx.exception.status_code, 400)

    def test_15_expired_otp_rejected_and_cleaned_up(self):
        phone = f"+91979{uuid.uuid4().int % 10_000_000:07d}"
        req_res, otp_code = self._request_otp_oob(phone)
        clean_phone = req_res["phone"]

        expired_ts = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
        self.conn.execute("UPDATE otp_verifications SET expires_at=? WHERE phone=?", (expired_ts, clean_phone))
        self.conn.commit()

        with self.assertRaises(HTTPException) as ctx:
            AccessService.verify_otp(self.conn, phone, otp_code)
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertIn("expired", ctx.exception.detail.lower())

        # Expired row should be cleaned up
        row = self.conn.execute("SELECT * FROM otp_verifications WHERE phone=?", (clean_phone,)).fetchone()
        self.assertIsNone(row)

    def test_16_existing_merchant_receives_short_lived_session_token(self):
        phone = f"+91978{uuid.uuid4().int % 10_000_000:07d}"
        verification_token = self._verify_phone_for_provision(phone)
        prov = AccessService.provision_merchant_shop(self.conn, MerchantProvisionIn(
            phone=phone,
            shop_name="Secure Session Store",
            owner_name="Asha Devi",
            business_kind="kirana",
            verification_token=verification_token,
        ))

        cred = self.conn.execute(
            "SELECT secret_token FROM merchant_access_credentials WHERE business_id=?",
            (prov["business_id"],),
        ).fetchone()
        self.assertIsNotNone(cred)

        # Existing merchant logs in via fresh OTP
        _, otp_code = self._request_otp_oob(phone)
        login_res = AccessService.verify_otp(self.conn, phone, otp_code)
        self.assertTrue(login_res["existing_merchant"])
        session = login_res["merchant_session"]
        self.assertIsNotNone(session)

        # Must issue a fresh short-lived session token, not the static secret_token
        self.assertNotEqual(session["token"], cred["secret_token"])
        self.assertTrue(session["token"].startswith("sess_"))

        # Verify token is accepted by superintelligence.verify_token and is short-lived (<= 48h, not 365d)
        auth_ctx = superintelligence.verify_token(self.conn, f"Bearer {session['token']}")
        self.assertEqual(auth_ctx.business_id, prov["business_id"])
        self.assertEqual(auth_ctx.role, "owner")

        tok_row = self.conn.execute("SELECT expires_at FROM auth_tokens WHERE token=?", (session["token"],)).fetchone()
        exp_dt = datetime.fromisoformat(tok_row["expires_at"])
        remaining = exp_dt - datetime.now(timezone.utc)
        self.assertLessEqual(remaining, timedelta(hours=dukaanmitra_platform.OTP_SESSION_TTL_HOURS + 1))

    def test_17_provisioning_requires_valid_single_use_verification_token(self):
        phone = f"+91977{uuid.uuid4().int % 10_000_000:07d}"
        other_phone = f"+91976{uuid.uuid4().int % 10_000_000:07d}"

        # Missing token rejected
        with self.assertRaises(HTTPException) as ctx:
            AccessService.provision_merchant_shop(self.conn, MerchantProvisionIn(
                phone=phone, shop_name="No Token Shop", owner_name="Test", business_kind="kirana"
            ))
        self.assertEqual(ctx.exception.status_code, 400)

        # Token for different phone rejected
        other_token = self._verify_phone_for_provision(other_phone)
        with self.assertRaises(HTTPException) as ctx:
            AccessService.provision_merchant_shop(self.conn, MerchantProvisionIn(
                phone=phone, shop_name="Wrong Phone Shop", owner_name="Test",
                business_kind="kirana", verification_token=other_token
            ))
        self.assertEqual(ctx.exception.status_code, 400)

        # Valid token works once, then replay is rejected
        valid_token = self._verify_phone_for_provision(phone)
        prov = AccessService.provision_merchant_shop(self.conn, MerchantProvisionIn(
            phone=phone, shop_name="Valid Token Shop", owner_name="Test",
            business_kind="kirana", verification_token=valid_token
        ))
        self.assertTrue(prov["success"])

        with self.assertRaises(HTTPException) as ctx:
            AccessService.provision_merchant_shop(self.conn, MerchantProvisionIn(
                phone=phone, shop_name="Replay Token Shop", owner_name="Test",
                business_kind="kirana", verification_token=valid_token
            ))
        self.assertEqual(ctx.exception.status_code, 400)

    def test_18_otp_rate_limiting_per_phone_and_per_ip(self):
        # Find registered route handlers directly to test per-phone and per-IP rate limiting
        routes_by_path = {getattr(r, "path", None): getattr(r, "endpoint", None) for r in app.app.routes}
        otp_req_endpoint = routes_by_path["/api/v1/access/otp-request"]
        otp_verify_endpoint = routes_by_path["/api/v1/access/otp-verify"]

        def _make_request(client_ip: str) -> Request:
            scope = {
                "type": "http",
                "method": "POST",
                "path": "/api/v1/access/otp-request",
                "headers": [],
                "client": (client_ip, 12345),
            }
            return Request(scope)

        # Per-phone limit on otp-request
        phone = f"+91975{uuid.uuid4().int % 10_000_000:07d}"
        with patch.object(AccessService, "send_otp", return_value="mock_sms"):
            for i in range(dukaanmitra_platform.OTP_REQUEST_PHONE_LIMIT):
                res = otp_req_endpoint(OtpRequestIn(phone=phone), _make_request(f"10.0.0.{i + 1}"))
                self.assertTrue(res["success"])
                self.assertNotIn("dev_otp", res)
            with self.assertRaises(HTTPException) as ctx:
                otp_req_endpoint(OtpRequestIn(phone=phone), _make_request("10.0.0.99"))
            self.assertEqual(ctx.exception.status_code, 429)

        # Per-IP limit on otp-request across distinct phones
        otp_rate_limiter.reset()
        shared_ip = "192.0.2.50"
        with patch.object(AccessService, "send_otp", return_value="mock_sms"):
            for i in range(dukaanmitra_platform.OTP_REQUEST_IP_LIMIT):
                distinct_phone = f"+9197400{i:05d}"
                res = otp_req_endpoint(OtpRequestIn(phone=distinct_phone), _make_request(shared_ip))
                self.assertTrue(res["success"])
            with self.assertRaises(HTTPException) as ctx:
                otp_req_endpoint(OtpRequestIn(phone="+919740099999"), _make_request(shared_ip))
            self.assertEqual(ctx.exception.status_code, 429)

        # Per-phone limit on otp-verify
        otp_rate_limiter.reset()
        verify_phone = f"+91973{uuid.uuid4().int % 10_000_000:07d}"
        for i in range(dukaanmitra_platform.OTP_VERIFY_PHONE_LIMIT):
            with self.assertRaises(HTTPException) as ctx:
                otp_verify_endpoint(OtpVerifyIn(phone=verify_phone, otp="123456"), _make_request(f"10.1.0.{i + 1}"))
            self.assertEqual(ctx.exception.status_code, 400)
        with self.assertRaises(HTTPException) as ctx:
            otp_verify_endpoint(OtpVerifyIn(phone=verify_phone, otp="123456"), _make_request("10.1.0.99"))
        self.assertEqual(ctx.exception.status_code, 429)

if __name__ == '__main__':
    unittest.main()
