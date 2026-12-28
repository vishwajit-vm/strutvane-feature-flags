# NEXT: `feat/feature-flags-0.1`

Branch: `feat/feature-flags-0.1` (from `origin/main`, which held only README and LICENSE). Design: hub RFC-0034 (draft hub PR vishwajit-vm/strutvane#92).

## Done
- Scaffold: synced library files copied verbatim from strutvane-tooling `origin/main` `canonical/` (not a tooling manifest target yet), package.json (`strutvane` block, peer `@strutvane/framework ^0.5.0`, dev 0.5.8), a `minor` changeset, CLAUDE.md, RELEASE-READINESS.md.
- Source per RFC-0034: definitions, rollouts, scopes, resolution with per-view caching, memory and database stores, service and facade, deny-by-default access, HTTP API, two read-only screens, events, `features:purge`, provider, installer.
- Tests: service (SQLite + PGlite), HTTP attack-style suites, RLS as a runtime role on PGlite, provider/screens/command, installer (real installer kit + sandbox replay), access, units with fuzzed parsers and rollout properties, type-level tests. Local full run: 140 tests, coverage above 90/90/85/90 *(agent-reported)*.

- Security review (security-reviewer agent): 0 critical, 0 high, 2 medium, 2 low, 2 info; all addressed with regression tests (guests answer globally only; list filters reach the permission check; memory store only in testing/local/development; unknown body keys never echoed; OIDC-style user ids accepted and odd ids answered without a user; wildcard-grant guidance in the installer, config and README).

- Gate after the review fixes (f071b25), `npm ci` then `npm run ci` 3x in a row, all green: 8 files, 143 tests each run; coverage 97.6 / 94.36 / 99.17 / 98.57 (statements / branches / functions / lines); build OK *(agent-reported)*. `npm audit --omit=dev --audit-level=high`: 0.

## Half-done
- PR open, held until RFC-0034 is accepted.

## Next
1. After RFC-0034 is accepted: merge the PR, set up the npm trusted publisher and `RELEASE_ENABLED`, then the version PR.

## Framework gaps (RFC-0034 §11)
No FeatureFlags contract/token in the framework; no request-scoped store (WeakMap per HttpContext instead); screens are read-only (toggles via the API); `timeField` is required (flags rows carry `updatedAt: null`); no bulk delete and an untyped `Model` cast (`src/orm.ts`); no tenant directory (purge takes `--tenant`); two `TenantRequiredError` classes (matched by name/code); installers can't ask questions (tenancy from flags or `config/tenancy.ts`); no shared cache (F16); `@strutvane/auth`'s `can()` drops the `context` argument (per-flag grants need a custom provider).

## How to verify
- `npm ci` then `npm run ci` (no Docker: SQLite and PGlite in process).
