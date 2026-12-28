# CLAUDE.md: Strutvane Feature flags (`@strutvane/feature-flags`)

Project memory for Claude Code in this repository. Keep it short, accurate and current.

## Ecosystem memory (shared by every Strutvane repo)

@.claude/ECOSYSTEM.md

## What this repo is

Typed feature flags for Strutvane apps (Laravel Pennant): flags declared in code (`defineFlag`: boolean or variants), overrides per user, tenant, plan or globally in the database, deterministic percentage rollouts, per-request caching, a client and an admin JSON API, admin screens through the framework's screen registry, change events and `features:purge`. An **add-on**: depends only on `@strutvane/framework` (peer + dev, `^0.5.0`; dev pinned to 0.5.8) through its public subpaths, never on another add-on. Design: hub RFC-0034.

## Status

- 0.1 in development on `feat/feature-flags-0.1` (version `0.0.0` + a minor changeset → `0.1.0`). Not on npm. See `NEXT.md` and `RELEASE-READINESS.md`.
- Not yet a target in strutvane-tooling's `manifest.json`: the synced files were copied verbatim from tooling `origin/main`.

## Commands

- `npm run ci`: Biome → tsc → Vitest with coverage (90/90/85/90) → tsdown. No Docker: SQLite (`node:sqlite`) and PGlite run in process.
