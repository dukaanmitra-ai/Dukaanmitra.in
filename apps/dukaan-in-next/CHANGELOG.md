# Changelog

## [1.1.0](https://github.com/dukaanmitra-ai/Dukaanmitra.in/compare/dukaan-in-next-v1.0.0...dukaan-in-next-v1.1.0) (2026-12-12)


### Features

* **a11y:** add localized SkipLink and deduplicate main landmarks in dukaan-in-next ([#169](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/169)) ([c215b18](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/c215b18325bda4c67a373c1cfbdfd1d81388fa87))
* add client-side spreadsheet parser and idempotent batch catalog import API ([#44](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/44)) ([61c4a7b](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/61c4a7b14efb454922984e3217219ea1c07de3df))
* add scheduled metrics cron aggregation and authenticated ledger API ([#80](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/80)) ([c9f5be1](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/c9f5be1dab86587e5a94282a6962bdc72b97e3a0))
* add serverless /api/leads pipeline with Firestore persistence and n8n sales handoff ([#41](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/41)) ([6db8216](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/6db8216dc71b35f5b882066bcdeb4572d745723f))
* **analytics:** first-party UTM attribution with direct GA4 and LinkedIn loaders ([#43](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/43)) ([e0e953d](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/e0e953d6d66343c6f3cfcc952d828a0bdb5ff727))
* Core-engine RBAC, monthly quota guard, and Razorpay Subscriptions portal ([#42](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/42)) ([26e6379](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/26e6379e6a93c9a8e35c649beb354443e4f9f2df))
* **core-engine:** Postgres transactional outbox and n8n webhook dispatcher ([#140](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/140)) ([b98bf93](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/b98bf936044dee0a68bdf5b4940b556d193bd196))
* daily MRR snapshot tables, deterministic Copilot tools, and paginated SAP revenue metrics ([#105](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/105)) ([0c84172](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/0c841720b4881857216261d67e5bb190e3a8e1e2))
* **evals:** add golden-dataset pytest & Vitest evaluation harness with nightly Groq Llama-3.3-70b checks ([#107](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/107)) ([75c793b](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/75c793b0f372762942542bf83e92731f2ab868d2))
* Firestore offline PWA and unified two-way merchant support ([#45](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/45)) ([e236602](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/e2366023349c9f332dd8ce0ece4a85ac7ced6ef6))
* Firestore-backed feedback store, dynamic prompt injection, MRR snapshots, and cycle breakers ([#48](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/48)) ([6d65fa5](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/6d65fa562bba710b31af393cba42cc1fe5cb4b12))
* initial commit of DukaanMitra-OS on Desktop - India-First Retail Superintelligence Operating System ([42c6fa6](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/42c6fa6765a33335172e87022787588f956a42ab))
* unified Groq Llama-3.3-70b gateway and core-engine n8n event bridge ([#40](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/40)) ([245df0b](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/245df0bb965dcb6037d28ca7d736e42eb3444dad))
* unify Firestore subscriptions, transactional MRR, and grounded forecasting ([#152](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/152)) ([feb4645](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/feb464597f022c4924347c5beb62de6f45771ff4))
* **workflow-guard:** add shared recursion guard contract and runtime middleware ([#47](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/47)) ([7d0647d](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/7d0647d98f463e5db92b485745a0b7bbb9da8e9f))


### Bug Fixes

* **a11y:** add focus-visible rings and dark-mode ring token to dukaan-in-next primitives ([#173](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/173)) ([0307b45](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/0307b450a6c74c37f7df04382b40d92ef9a14fe7))
* clean module registry documentation ([a1db86b](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/a1db86b12ff5e2d4d6a95acdc28509dd81b398d2))
* restore broken assets, layout defects, typography, and accessibility gaps ([#69](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/69)) ([24658e0](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/24658e0bdebe5bfe0466708bc9da7cd9f1014a94))
* **security:** require authentication and shop ownership in Supabase ingest route ([#93](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/93)) ([339362e](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/339362ed7e7e8df5ad5eaa0b0543621a3b398c51))
* **security:** verify Firebase ID token and derive actor server-side in execute-action ([#92](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/92)) ([54cd9a9](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/54cd9a9d28d23aea0a21eaff3a46a3b8a587869c))


### Performance Improvements

* add cursor-paginated queries and server-side KPI aggregations ([#133](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/133)) ([b95078d](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/b95078dc85b148c891eb5bc4fdcab175eabd1371))
