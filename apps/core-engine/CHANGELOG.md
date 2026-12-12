# Changelog

## [1.1.0](https://github.com/dukaanmitra-ai/Dukaanmitra.in/compare/core-engine-v1.0.0...core-engine-v1.1.0) (2026-12-12)


### Features

* add client-side spreadsheet parser and idempotent batch catalog import API ([#44](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/44)) ([61c4a7b](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/61c4a7b14efb454922984e3217219ea1c07de3df))
* Core-engine RBAC, monthly quota guard, and Razorpay Subscriptions portal ([#42](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/42)) ([26e6379](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/26e6379e6a93c9a8e35c649beb354443e4f9f2df))
* **core-engine:** add centralized auth and webhook verification middleware ([#89](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/89)) ([bc385b0](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/bc385b04805b1d5d2eae077ec8a645f7ca63aef8))
* **core-engine:** Postgres transactional outbox and n8n webhook dispatcher ([#140](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/140)) ([b98bf93](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/b98bf936044dee0a68bdf5b4940b556d193bd196))
* **core-engine:** wire OpenWABridge to EventRouter, Prisma, and AI routes ([#158](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/158)) ([af7ee6e](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/af7ee6e01291b9122cc717de785ec0e3c75dca14))
* **domain:** configure dukaanmitra.in production domain routing, rate limiting, and public verification gate ([47512dd](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/47512dd863e2872fba072b4aaea6b4adcc57a5b5))
* **dukaanmitra:** unify monorepo architecture with OpenWA WhatsApp AI commerce and 20 enterprise agents ([456d9b6](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/456d9b67c5a947120cfd2eed888ceffde8c8afed))
* initial commit of DukaanMitra-OS on Desktop - India-First Retail Superintelligence Operating System ([42c6fa6](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/42c6fa6765a33335172e87022787588f956a42ab))
* **openwa:** bind rmyndharis/OpenWA dashboard and API to port 2785 with unified dukaanmitra.in domain ingress ([e039336](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/e039336a48c7b3eff3e0abafbc21b155120e0b23))
* unified Groq Llama-3.3-70b gateway and core-engine n8n event bridge ([#40](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/40)) ([245df0b](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/245df0bb965dcb6037d28ca7d736e42eb3444dad))
* **workflow-guard:** add shared recursion guard contract and runtime middleware ([#47](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/47)) ([7d0647d](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/7d0647d98f463e5db92b485745a0b7bbb9da8e9f))


### Bug Fixes

* clean module registry documentation ([a1db86b](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/a1db86b12ff5e2d4d6a95acdc28509dd81b398d2))
* **core-engine:** repair Hinglish khata routing, maker-checker confirmation, and ONDC idempotency ([#138](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/138)) ([9e2945d](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/9e2945d484d4e318a680f46a27456fcad871c555))


### Performance Improvements

* **core-engine:** batch inventory queries, preload catalog map, and hand off resolved products ([#129](https://github.com/dukaanmitra-ai/Dukaanmitra.in/issues/129)) ([53611bd](https://github.com/dukaanmitra-ai/Dukaanmitra.in/commit/53611bdc7b972d4ce1949340b11d50f69270f627))
