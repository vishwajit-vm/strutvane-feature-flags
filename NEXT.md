# NEXT: `feat/feature-flags-0.1`

Branch: `feat/feature-flags-0.1` (from `origin/main`, which held only README and LICENSE). Design: hub RFC-0034 (draft hub PR vishwajit-vm/strutvane#92).

## Done
- Scaffold: synced library files copied verbatim from strutvane-tooling `origin/main` `canonical/` (this repo is not a target in tooling's `manifest.json` yet), package.json (`strutvane` block, peer `@strutvane/framework ^0.5.0`, dev 0.5.8), a `minor` changeset, CLAUDE.md, RELEASE-READINESS.md.

## Half-done
- Source and tests: not started at this commit.

## Next
1. Source: names, errors, messages, definitions, rollouts, scopes, resolution, stores (memory + database), service, facade, access, HTTP API, screens, events, `features:purge`, provider, installer.
2. Tests on SQLite and PGlite (RLS as a runtime role), attack-style HTTP suites, fuzzed parsers, type-level tests.
3. Gate 3x, security review, gate 3x, PR (held until RFC-0034 is accepted).

## How to verify
- `npm ci` then `npm run ci`.
