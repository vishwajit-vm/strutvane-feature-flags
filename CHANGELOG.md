# @strutvane/feature-flags

## 0.1.4

### Patch Changes

- 2cb480d: Accepts @strutvane/framework 0.8: the peer range and `strutvane.compat` add `^0.8.0` (now `^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0`), so the package installs next to framework 0.8.0 and the 0.8 CLI loads it. The lower bound is unchanged.

## 0.1.3

### Patch Changes

- db8c8c3: Accepts @strutvane/framework 0.7: the peer range and `strutvane.compat` become `^0.5.0 || ^0.6.0 || ^0.7.0`, so the package installs next to framework 0.7.0 and the 0.7 CLI loads it. The lower bound is unchanged.

## 0.1.2

### Patch Changes

- cc16795: Accepts `@strutvane/framework` 0.6. The peer range and `strutvane.compat` are now `^0.5.0 || ^0.6.0`, so the package installs next to framework 0.6 and the 0.6 CLI loads it (the CLI refuses a package whose compat range does not accept its version). No code change: framework 0.5 keeps working as before.

## 0.1.1

### Patch Changes

- 11f7df9: Fix tenancy detection in teams apps made by `npm create strutvane --teams` (acceptance A-15, A-16). Their `config/tenancy.ts` is written as JSON (`"enabled": true`), which the installer read as "tenancy off": it printed "Tenancy is off" and wrote only the global overrides table, and installing again with `--tenancy` kept that migration ("0 file(s) changed"). The installer now reads quoted and bare keys (comments ignored), refuses when the file sets tenancy in code it can't read (answer `--tenancy` or `--no-tenancy`), and, when installing again over a migration that doesn't match the app's tenancy, stops before changing anything with the exact fix.

## 0.1.0

### Minor Changes

- 82e1d31: First release of `@strutvane/feature-flags`, typed feature flags for `@strutvane/framework` 0.5, in the spirit of Laravel Pennant. Flags are declared in code with `defineFlag` (a boolean or one of a fixed list of variants, with a default) and resolved per scope: a locked global override (the platform's kill switch) first, then user, tenant and plan overrides stored in the database (tenant and per-tenant user overrides only for flags declared `tenantOverridable`, in a tenant table with row-level security on PostgreSQL), then global overrides, an optional resolver function, a deterministic percentage rollout by user or tenant (SHA-256 buckets, the same answer on every process), and the default. `Feature.active(flag, scope)` and `Feature.value(flag, scope)` read flags from app code; `Feature.forRequest(ctx)` caches the answers for one request. A JSON API serves the caller's client-visible flags to the browser, and an admin API (deny by default, `feature_flags.view` / `feature_flags.update`; tenant admins limited to their own tenant and users) lists flags and overrides and sets or clears an override. Two admin screens are registered through the framework's screen registry, every change emits a `feature_flags.changed` or `feature_flags.cleared` event (with a UUIDv7 `eventId`) and writes one info log line, a failed read answers each flag's declared default, `node strut features:purge` removes overrides of flags that are no longer declared (`--tenant` required with tenancy), and `node strut install:feature-flags` writes the config, an example flag, the app provider, the migration (UUIDv7 override ids) and the `.env` key, adds `feature_flags` to auth's `wildcardExclude`, and refuses a table-name clash. SQLite and PostgreSQL are supported; MySQL and MariaDB are not yet. An in-memory store keeps tests free of a database.
