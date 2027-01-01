# CLAUDE.md: Strutvane Feature flags (`@strutvane/feature-flags`)

Project memory for Claude Code in this repository. Keep it short, accurate and current.

## Ecosystem memory (shared by every Strutvane repo)

@.claude/ECOSYSTEM.md

## What this repo is

Typed feature flags for Strutvane apps (Laravel Pennant): flags declared in code (`defineFlag`: boolean or variants), overrides per user, tenant, plan or globally in the database, deterministic percentage rollouts, per-request caching, a client and an admin JSON API, admin screens through the framework's screen registry, change events and `features:purge`. An **add-on**: depends only on `@strutvane/framework` (peer + dev, `^0.5.0`; dev pinned to 0.8.0) through its public subpaths, never on another add-on. Design: hub RFC-0034 (accepted in hub#92, decision #163).

## Status

- 0.1 in development on `feat/feature-flags-0.1` (version `0.0.0` + a minor changeset → `0.1.0`). Not on npm. See `NEXT.md` and `RELEASE-READINESS.md`.
- Not yet a target in strutvane-tooling's `manifest.json`: the synced files were copied verbatim from tooling `origin/main`.

## Commands

- `npm run ci`: Biome → tsc → Vitest with coverage (90/90/85/90) → tsdown. No Docker: SQLite (`node:sqlite`) and PGlite run in process.

## Code map (`src/`)

- `budget.ts` (`withBudget`: time budgets for resolvers and permission checks), `define.ts` (`defineFlag`, `tenantOverridable`, value encoding), `registry.ts` (declared flags), `rollout.ts` (SHA-256 buckets), `scope.ts` (scopes and override targets, tenant guard), `view.ts` (`ScopedFeatures`: one scope's answers, resolution order, plan resolver), `service.ts` (`FeatureFlags`), `facade.ts` (`Feature`, `features()`).
- `store/` (`types.ts` contract, `memory.ts`, `database.ts` over the two tables through `orm.ts`, the one audited `Model` cast).
- `access.ts` (area of a request, deny-by-default permission check), `http/` (handlers, strict query and body parsers, views, RFC 9457 responses).
- `screens.ts` + `messages.ts` (two read-only `table-timeline` screens, catalog labels), `events.ts`, `commands.ts` (`features:purge`), `provider.ts` (also the boot warning when auth's `wildcardExclude` misses the permissions), `installer.ts` + `install/stubs.ts`, `install/clash.ts` (table-name clash refusal), `install/auth.ts` (the one comment-aware edit of `config/auth.ts`).
- Tests: `test/helpers/app.ts` boots a real Application on SQLite or PGlite (runtime role for RLS); suites per area (`service`, `http`, `rls`, `provider`, `installer`, `access`, `units`, `types.test-d`), `accepted` (the RFC-0034 acceptance amendments and the security follow-ups) and `exact-match` (the database store on a case-folding fake engine).
