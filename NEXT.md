# NEXT: `feat/feature-flags-0.1`

Branch: `feat/feature-flags-0.1` (from `origin/main`, which held only README and LICENSE). Design: hub RFC-0034 (draft hub PR vishwajit-vm/strutvane#92).

## Done
- Scaffold: synced library files copied verbatim from strutvane-tooling `origin/main` `canonical/` (not a tooling manifest target yet), package.json (`strutvane` block, peer `@strutvane/framework ^0.5.0`, dev 0.5.8), a `minor` changeset, CLAUDE.md, RELEASE-READINESS.md.
- Source per RFC-0034: definitions, rollouts, scopes, resolution with per-view caching, memory and database stores, service and facade, deny-by-default access, HTTP API, two read-only screens, events, `features:purge`, provider, installer.
- Tests: service (SQLite + PGlite), HTTP attack-style suites, RLS as a runtime role on PGlite, provider/screens/command, installer (real installer kit + sandbox replay), access, units with fuzzed parsers and rollout properties, type-level tests. Local full run: 140 tests, coverage above 90/90/85/90 *(agent-reported)*.

## Half-done
- Gate 3x under lane b, security review, gate 3x again, PR.

## Next
1. `npm ci`, then `npm run ci` 3x in a row.
2. Security review of the package diff; fix findings with regression tests; gate 3x.
3. PR "feat: @strutvane/feature-flags 0.1 (RFC-0034)", held until RFC-0034 is accepted.

## Framework gaps (RFC-0034 §11)
No FeatureFlags contract/token in the framework; no request-scoped store (WeakMap per HttpContext instead); screens are read-only (toggles via the API); `timeField` is required (flags rows carry `updatedAt: null`); no bulk delete and an untyped `Model` cast (`src/orm.ts`); no tenant directory (purge takes `--tenant`); two `TenantRequiredError` classes (matched by name/code); installers can't ask questions (tenancy from flags or `config/tenancy.ts`); no shared cache (F16).

## How to verify
- `npm ci` then `npm run ci` (no Docker: SQLite and PGlite in process).
