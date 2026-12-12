# Security, Access Controls & Compliance Report (v3.0)

> **Document Status:** CANONICAL
> **Classification:** INTERNAL CONFIDENTIAL

DukaanMitra prioritizes robust data isolation, cryptographic integrity, and compliance across Indian retail networks. This audit details security postures, threat matrices, and vulnerability fixes.

---

## Security Audit Scorecard

| Security Domain | Posture Assessment | Threat Mitigation Level | Status |
| :--- | :--- | :--- | :--- |
| **API Keys Isolation** | Express `/api/ai/*` proxy with Firebase ID token auth, rate limiting, and payload limits | No Client-Side `GEMINI_API_KEY` Exposure | 🟢 Verified |
| **Data Persistence Isolation** | Multi-tenant Firestore Rules requiring `email_verified == true` and `/admins/{uid}` lookup | Strict Owner & Admin Isolation | 🟢 Verified |
| **Access Controls** | Firebase Auth + Firestore `/admins/{uid}` verification (no `localStorage` admin bypass) | Verified Admin Gating | 🟢 Verified |
| **Information Security** | Explicit doc clearance boundaries | Internal Docs Gated to Verified SuperAdmins | 🟢 Verified |

---

## Core Security Controls

### 1. Admin & Internal Route Protection
- Admin routes (`/admin`, `/bible`, `/engineering-bible`, `/seo-dashboard`) require a verified Firebase Auth user with a matching `/admins/{uid}` document in Firestore.
- Instant demo sessions (`dm_demo_auth`) are restricted exclusively to the sandboxed merchant view and cannot grant `superadmin` privileges.

### 2. Multi-Tenant Firestore Isolation Rules
Firestore rules enforce verified email addresses for store creation, strict owner checks (`ownerUid == request.auth.uid`), and database-backed admin membership (no hardcoded personal email bypass):
```javascript
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function isEmailVerified() {
      return request.auth != null && request.auth.token.email_verified == true;
    }
    function isAdmin() {
      return request.auth != null &&
        exists(/databases/$(database)/documents/admins/$(request.auth.uid));
    }
  }
}
```

### 3. Server-Side Secret & AI Proxy Isolation
- **Rule:** Client bundles built by Vite must never embed `GEMINI_API_KEY` or `API_KEY`.
- **Implementation:** All Gemini requests in `services/geminiService.ts` call authenticated `/api/ai/*` routes on the Node.js Express server (`server.ts`), which verifies Firebase ID tokens, enforces rate limits and payload size limits, and reads `process.env.GEMINI_API_KEY` strictly on the server.
