# NEXT: `feat/feature-flags-0.1`

Branch: `feat/feature-flags-0.1` (from `origin/main`, which held only README and LICENSE). Design: hub RFC-0034, **accepted** in hub#92 (decision #163) with amendments (RFC §15 decisions, §16 follow-ups).

## Done
- Scaffold: synced library files copied verbatim from strutvane-tooling `origin/main` `canonical/` (not a tooling manifest target yet), package.json (`strutvane` block, peer `@strutvane/framework ^0.5.0`, dev 0.5.8), a `minor` changeset, CLAUDE.md, RELEASE-READINESS.md.
- Source per RFC-0034: definitions, rollouts, scopes, resolution with per-view caching, memory and database stores, service and facade, deny-by-default access, HTTP API, two read-only screens, events, `features:purge`, provider, installer.
- Tests: service (SQLite + PGlite), HTTP attack-style suites, RLS as a runtime role on PGlite, provider/screens/command, installer (real installer kit + sandbox replay), access, units with fuzzed parsers and rollout properties, type-level tests. Local full run: 140 tests, coverage above 90/90/85/90 *(agent-reported)*.

- Security review (security-reviewer agent): 0 critical, 0 high, 2 medium, 2 low, 2 info; all addressed with regression tests (guests answer globally only; list filters reach the permission check; memory store only in testing/local/development; unknown body keys never echoed; OIDC-style user ids accepted and odd ids answered without a user; wildcard-grant guidance in the installer, config and README).

- Gate after the review fixes (f071b25), `npm ci` then `npm run ci` 3x in a row, all green: 8 files, 143 tests each run; coverage 97.6 / 94.36 / 99.17 / 98.57 (statements / branches / functions / lines); build OK *(agent-reported)*. `npm audit --omit=dev --audit-level=high`: 0.

- RFC-0034 acceptance amendments (all 11 package follow-ups of §16): `tenantOverridable` (default off; tenant and per-tenant user overrides only for such flags, 403 for tenant admins otherwise, stored rows ignored and shown stale); platform-only `locked` global overrides that win over every source (three-valued on writes: not naming it keeps the lock); a store read error answers the declared default only; the installer adds `feature_flags` to auth's `wildcardExclude` (comment-aware, quoted or bare key, refuses on `feature_flags.*` grants) and refuses a table-name clash, and the provider warns at boot when the exclusion is missing; exact matching of flag/scope ids in code (case-folding engines), refusing a case-only collision; a 250 ms budget per flag resolver, flags of a view resolved in parallel; purge requires `--tenant` with tenancy; UUIDv7 override ids (URL ids lowercase v7 only; a non-v7 id generator is refused at write time); events `feature_flags.changed/.cleared/.purged` with `eventId` and `tenantId`, no event on an unchanged write, one info log line per change; admin flag rows' `updatedAt` is the newest override in the caller's place (else boot time).
- Security review of the delta: 0 critical, 0 high; 1 medium-high, 1 medium, 1 low-medium, 3 low, info items. All fixed with regression tests in `test/accepted.test.ts`, `test/installer.test.ts`, `test/exact-match.test.ts`, except: the 403-vs-404 order for tenant writes to non-overridable flags (kept and documented: tenant viewers see the flag list anyway) and `updatedAt` falling back to boot time (kept: the RFC's choice).

- Gate after the amendments and the review fixes: `npm ci` then `npm run ci` 3x in a row under lane b, all green: 10 files, 180 tests each run; coverage 97.84 / 93.24 / 98.95 / 98.8 (statements / branches / functions / lines); build OK *(agent-reported)*. `npm audit --omit=dev --audit-level=high`: 0.

## Half-done
- PR #1 ready for review (not merged).

## Next
1. Merge the PR, set up the npm trusted publisher and `RELEASE_ENABLED`, then the version PR.
2. Follow-ups (not 0.1): MySQL/MariaDB store contract run (README marks them unsupported); an `AbortSignal` for resolvers; a total time budget per view.

## Framework gaps (RFC-0034 §11)
No FeatureFlags contract/token in the framework; no request-scoped store (WeakMap per HttpContext instead); screens are read-only (toggles via the API); `timeField` is required (flag rows use the newest override time, else boot time); no bulk delete and an untyped `Model` cast (`src/orm.ts`); no tenant directory (purge takes `--tenant`, required with tenancy); no per-column collation (exact matching in code instead); two `TenantRequiredError` classes (matched by name/code); installers can't ask questions (tenancy from flags or `config/tenancy.ts`); no shared cache (F16); `@strutvane/auth`'s `can()` drops the `context` argument (per-flag grants need a custom provider).

## How to verify
- `npm ci` then `npm run ci` (no Docker: SQLite and PGlite in process).
