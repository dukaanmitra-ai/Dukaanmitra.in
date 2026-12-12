# Changelog

## [1.1.0](https://github.com/dukaanmitra-ai/Dukaanmitra.in/compare/ai-services-v1.0.0...ai-services-v1.1.0) (2026-12-12)


### Features

* **ai-engineering:** establish DukaanMitra AI Engineering Sandbox and Master Knowledge Bible v1.0 ([f4a6f97](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/f4a6f973f0124afaf3efd2f7cb9d37393fb10ba1))
* **ai-engineering:** implement DukaanMitra Core Brain PoC, MVP Magic Button, Voice Bookkeeping, OpenWA auto-pilot & MMP tiers ([c150da6](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/c150da6f80d29c19e86578dcb3893d16a885e163))
* **ai-gateway:** add Model Context Protocol (MCP) server, external AI simulator for ChatGPT & Gemini, frictionless login/auth routes, and OpenWA QR connect ([eda52c9](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/eda52c9852c4c43426cefb51b719c5c4d562cc3d))
* daily MRR snapshot tables, deterministic Copilot tools, and paginated SAP revenue metrics ([#105](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/105)) ([0c84172](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/0c841720b4881857216261d67e5bb190e3a8e1e2))
* **domain:** configure dukaanmitra.in production domain routing, rate limiting, and public verification gate ([47512dd](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/47512dd863e2872fba072b4aaea6b4adcc57a5b5))
* **evals:** add golden-dataset pytest & Vitest evaluation harness with nightly Groq Llama-3.3-70b checks ([#107](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/107)) ([75c793b](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/75c793b0f372762942542bf83e92731f2ab868d2))
* Firestore-backed feedback store, dynamic prompt injection, MRR snapshots, and cycle breakers ([#48](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/48)) ([6d65fa5](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/6d65fa562bba710b31af393cba42cc1fe5cb4b12))
* initial commit of DukaanMitra-OS on Desktop - India-First Retail Superintelligence Operating System ([42c6fa6](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/42c6fa6765a33335172e87022787588f956a42ab))
* **production:** finalize Vercel edge deployment, Agent Mesh, ADK, SDK, and cloud infra ([4a17294](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/4a172948c8933c16ebdf866499cfff53c55100fb))
* **sandbox:** enforce sandbox auth, role policies, and SQLite audit persistence ([#38](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/38)) ([350a919](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/350a919909aa1cc1a4af826ef79b5f4bf02fa9a8))
* unified Groq Llama-3.3-70b gateway and core-engine n8n event bridge ([#40](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/40)) ([245df0b](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/245df0bb965dcb6037d28ca7d736e42eb3444dad))
* unify Firestore subscriptions, transactional MRR, and grounded forecasting ([#152](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/152)) ([feb4645](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/feb464597f022c4924347c5beb62de6f45771ff4))
* **workflow-guard:** add shared recursion guard contract and runtime middleware ([#47](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/47)) ([7d0647d](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/7d0647d98f463e5db92b485745a0b7bbb9da8e9f))


### Bug Fixes

* **a11y:** enforce WCAG 2.2 AA contrast on console badges, amber CTA, and form controls ([#168](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/168)) ([c5a12f5](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/c5a12f5580d6ffcbac778d9923f151b4a9d12cdd))
* **ai-services:** enforce WhatsApp webhook HMAC signatures and admin authentication ([#79](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/79)) ([c876154](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/c876154b9769d0a7e1f376c3f9b7b76abab89ee0))
* clean module registry documentation ([a1db86b](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/a1db86b12ff5e2d4d6a95acdc28509dd81b398d2))


### Performance Improvements

* **ai-services:** batch sale_items queries, bulk outbox updates, and add composite indexes ([#124](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/124)) ([4bdbac6](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/4bdbac63d0dd550150b5bbe9d620c48937073256))
* **ai-services:** index sales frequency queries, bound lookback, and pre-index supplier benchmarks ([#127](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/127)) ([48198a3](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/48198a37177c03e57b37a65c3c8f983ee2987c24))
* **ai-services:** offload sync handlers and use bounded httpx AsyncClient ([#128](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/128)) ([af18eb9](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/af18eb94f29d4dbf91b13b0fb7b94b378bb05fc8))
* **ai-services:** replace nested benchmark scan with Aho-Corasick matcher ([#164](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/164)) ([9650759](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/96507590c19cf76995a9f2914e39a9e8be4e1201))
