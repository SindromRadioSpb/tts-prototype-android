# OpenAI catalog prep — Implementation Plan

> Native execution in the live session. Steps use checkboxes.

**Goal:** everything the ChatGPT plugin review needs that lives on our side, in release 3.11.987.
**Spec:** docs/superpowers/specs/2026-12-11-openai-catalog-prep-design.md

## Global Constraints
- Secrets only in the environment: `DEMO_REVIEW_LOGIN`, `DEMO_REVIEW_PASSWORD`, `OPENAI_APPS_CHALLENGE`. Never in the repo or ZIP.
- Edit the server file only with Read/Edit (privacy hook). Version lockstep + `?v=` + i18n `--write-lock`.
- Contact address on public pages: peter@kolosei.com.

## Review Focus
- Demo login with env unset → 404, not a working empty password.
- Brute force: 429 after the failure budget; correct password still refused while locked.
- `return` that points off-site → default path.
- Seeding twice (two logins) → still one sample material.
- Challenge route with env unset → 404; set → exact token, no trailing newline.

### Task 1: demo review login + challenge route
Files: create `auth/demoReviewLogin.js`, `tests/demoReviewLogin.server.test.js`; modify the server file (mount after Google sign-in; capture assistant install result).
- `mountDemoReviewLogin(app, { env, sessions, sessionTtlSec, setSessionCookie, ensureUser, cloudConsent, seed, audit, limiter })`
- `POST /api/auth/demo-login` → `{ok:true, return}`; 404 `DEMO_DISABLED`; 401 `BAD_CREDENTIALS`; 429 `TOO_MANY_AUTH_FAILURES`.
- `GET /api/auth/demo-login/enabled` not needed: `/api/auth/providers` gets `demo:{enabled}` via an option `demoEnabled()` in googleSignInRoutes.
- `mountAppsChallenge(app, { env })` in the same module: `GET /.well-known/openai-apps-challenge`.
- Tests: disabled → 404; short password → disabled; wrong → 401; right → cookie + ensureUser + consent + seed called; seed failure still 200; lockout; challenge 404/200 text/plain exact.

### Task 2: sample material seed
Files: create `assistant/demo/sample-material.json`, `assistant/demoSeed.js`, `tests/assistantDemoSeed.server.test.js`.
- `seedDemoMaterial({ work, repo, userId })` → `'seeded' | 'exists'`; uses createMaterial → submitPart (all rows) → finishOrder.
- Test against the real orderWork with in-memory repo/artifacts as in assistantChatOrders tests: first call seeded + READY; second call exists.

### Task 3: tool hints, cloud url, consent text
- mcp.js hints per spec §6; withLink CLOUD_* → `/library.html#cloud`. Update assistantMcp tests.
- Locales ru/en/he `assistantConsent.can` text; consent page link «Вход для проверки» (`assistantConsent.reviewLogin`) shown when providers.demo.enabled.

### Task 4: pages
- `public/review-login.html` + `public/js/review-login.js` (ru/en by `navigator.language`, no i18n bundle dependency).
- `public/support.html` (ru/en). Privacy/terms sections per spec §5.
- Room ☁ dialog: link `#roomCloudReview` shown when providers.demo.enabled (library-ui reads providers already for Google).
- Tests: tests for review-login.js redirect/errors (jsdom), Room link wiring.

### Task 5: catalog package
- `catalog/openai/plugin.json`, `mcp.json`, `assets/logo.png`, `README.md`; `scripts/build-openai-plugin-zip.js`; `.gitignore` dist.
- Test: `tests/openaiPluginPackage.test.js` — JSON parses, 5/3 cases with required fields, limits (30/30/4000/128), URLs https on our host, no `test_credentials`.

### Task 6: release
- Version 3.11.987 lockstep, `npm test`, i18n smoke, reader-parity; pre-checks; push; poll; live check of `/support.html`, challenge 404, `/api/auth/providers`.
