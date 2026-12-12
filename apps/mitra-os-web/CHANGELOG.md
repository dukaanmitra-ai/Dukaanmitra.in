# Changelog: DukaanMitra Platform

> **Status:** ACTIVE
> **Classification:** PUBLIC (Google Indexable)

All notable changes to the DukaanMitra Platform will be documented in this file. This project adheres to Semantic Versioning (`vMAJOR.MINOR.PATCH`).

---

## [3.1.0](https://github.com/dukaanmitra-ai/Dukaanmitra.in/compare/mitra-os-web-v3.0.0...mitra-os-web-v3.1.0) (2026-12-12)


### Features

* add client-side spreadsheet parser and idempotent batch catalog import API ([#44](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/44)) ([61c4a7b](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/61c4a7b14efb454922984e3217219ea1c07de3df))
* add serverless /api/leads pipeline with Firestore persistence and n8n sales handoff ([#41](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/41)) ([6db8216](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/6db8216dc71b35f5b882066bcdeb4572d745723f))
* **ai-engineering:** implement DukaanMitra Core Brain PoC, MVP Magic Button, Voice Bookkeeping, OpenWA auto-pilot & MMP tiers ([c150da6](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/c150da6f80d29c19e86578dcb3893d16a885e163))
* **ai-gateway:** add Model Context Protocol (MCP) server, external AI simulator for ChatGPT & Gemini, frictionless login/auth routes, and OpenWA QR connect ([eda52c9](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/eda52c9852c4c43426cefb51b719c5c4d562cc3d))
* **analytics:** first-party UTM attribution with direct GA4 and LinkedIn loaders ([#43](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/43)) ([e0e953d](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/e0e953d6d66343c6f3cfcc952d828a0bdb5ff727))
* Core-engine RBAC, monthly quota guard, and Razorpay Subscriptions portal ([#42](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/42)) ([26e6379](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/26e6379e6a93c9a8e35c649beb354443e4f9f2df))
* **domain:** configure dukaanmitra.in production domain routing, rate limiting, and public verification gate ([47512dd](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/47512dd863e2872fba072b4aaea6b4adcc57a5b5))
* Firestore offline PWA and unified two-way merchant support ([#45](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/45)) ([e236602](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/e2366023349c9f332dd8ce0ece4a85ac7ced6ef6))
* Firestore-backed feedback store, dynamic prompt injection, MRR snapshots, and cycle breakers ([#48](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/48)) ([6d65fa5](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/6d65fa562bba710b31af393cba42cc1fe5cb4b12))
* initial commit of DukaanMitra-OS on Desktop - India-First Retail Superintelligence Operating System ([42c6fa6](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/42c6fa6765a33335172e87022787588f956a42ab))
* **mitra-os-web:** add static OG previews, blog share intents, and unified brand links ([#39](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/39)) ([ff9df13](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/ff9df134ec7ad039190c9cc9bfd7fc02112b39e6))
* **mitra-os-web:** adopt Radix UI Dialog and Drawer primitives for accessible overlays ([#126](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/126)) ([d955010](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/d955010402affd1d30408cabdf559cdca580062a))
* **mitra-os-web:** move shop modules to dedicated routes with inline ledger forms ([#74](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/74)) ([5233ea2](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/5233ea2c9c53732ff680ecdd563602be9824e2f9))
* **mitra-os-web:** refactor shared shell landmarks, focus tokens, and heading hierarchy ([#118](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/118)) ([2c24a64](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/2c24a64f0a4cf2a4543e08136ac38cbf9626dd1c))
* **mitra-os-web:** shared async state hooks, UI feedback primitives, and safe checkout ([#97](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/97)) ([6abfe71](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/6abfe71696d160896ed74669df9eb8c9542dff29))
* **production:** finalize Vercel edge deployment, Agent Mesh, ADK, SDK, and cloud infra ([4a17294](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/4a172948c8933c16ebdf866499cfff53c55100fb))
* unified Groq Llama-3.3-70b gateway and core-engine n8n event bridge ([#40](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/40)) ([245df0b](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/245df0bb965dcb6037d28ca7d736e42eb3444dad))
* unify Firestore subscriptions, transactional MRR, and grounded forecasting ([#152](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/152)) ([feb4645](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/feb464597f022c4924347c5beb62de6f45771ff4))


### Bug Fixes

* **a11y:** enforce WCAG 2.2 AA contrast on console badges, amber CTA, and form controls ([#168](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/168)) ([c5a12f5](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/c5a12f5580d6ffcbac778d9923f151b4a9d12cdd))
* clean module registry documentation ([a1db86b](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/a1db86b12ff5e2d4d6a95acdc28509dd81b398d2))
* **infra:** align Vercel rewrites, security headers, root payment APIs, and CSP allowlists ([#36](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/36)) ([a2aaf47](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/a2aaf47fbe72e07c59d6f4826de153ebaeb29f47))
* **mitra-os-web:** fail closed on missing Razorpay secret and use timing-safe comparison ([#87](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/87)) ([24a1b7e](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/24a1b7e1c1f6d90d66db087be8729bad7a3d2364))
* restore broken assets, layout defects, typography, and accessibility gaps ([#69](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/69)) ([24658e0](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/24658e0bdebe5bfe0466708bc9da7cd9f1014a94))
* **vercel:** resolve monorepo build failure, isolate web build command and promote vite to dependencies ([bb77b5e](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/bb77b5e6fb81a98e79c12e29fd3e3eabd829725d))


### Performance Improvements

* add cursor-paginated queries and server-side KPI aggregations ([#133](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/133)) ([b95078d](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/b95078dc85b148c891eb5bc4fdcab175eabd1371))
* **mitra-os-web:** lazy-load routes, split vendor chunks, and unblock head assets ([#135](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/135)) ([8c79ae4](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/8c79ae4eea88c825c756fa16a123ae51c4a3395c))

## [3.0.0] - 2026-07-25

### Added
- **Three-Layer Documentation System:** Classified the DukaanMitra Engineering Bible into Public, Developer, and Internal levels.
- **Access Gating & Handshake Simulation:** Added interactive bypass simulations and passcode vaults (`DM-INTERNAL-99`) for Developer and Internal specifications.
- **Enterprise Security Section:** Documented RBAC, ABAC, Single Sign-On (SSO), and dual-control approval mechanisms.

### Changed
- **Header Structure:** Replaced direct model/class labels in public sections with generalized conceptual structures (e.g., "AI Agent Overview", "Prompt Management (Conceptual)").
- **Accessibility Enhancements:** Upgraded color contrast ratios and responsive spacing metrics across all documentation viewports.

---

## [2.0.0] - 2026-06-15

### Added
- **Full-Stack Architecture:** Shifted from client-only architecture to Express + Vite full-stack server configuration.
- **Vite Bundler Optimization:** Implemented `esbuild` server-side compilation outputting to static CommonJS CJS bundles.
- **Multilingual SEO Support:** Automated XML Sitemap generation integrating Hindi, Tamil, Hinglish, and custom FAQ schemas.

---

## [1.0.0] - 2026-01-10

### Added
- **Initial MVP Release:** Core WhatsApp-first billing mechanics, local ledgers, and inventory catalog configurations.
- **Secure payment triggers** using pre-configured Razorpay checkout webhooks.
