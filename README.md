# strutvane-feature-flags

> **Status: 0.1 in development** (branch `feat/feature-flags-0.1`, not on npm yet). Design: hub [RFC-0034](https://github.com/vishwajit-vm/strutvane/blob/main/docs/rfcs/0034-feature-flags.md) (draft).

**Feature flags** for [Strutvane](https://github.com/vishwajit-vm/strutvane) apps, in the spirit of Laravel Pennant: typed flags declared in code, turned on per user, team (tenant), plan or for everyone, with stable percentage rollouts.

| | |
|---|---|
| Package | `@strutvane/feature-flags` |
| Needs | `@strutvane/framework` `^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0` (peer) |
| License | MIT © Vishwajit Mall |

## What you get

- **`defineFlag`**: boolean flags and variant flags (`'control' | 'blue' | 'green'`), typed from the declaration, checked when declared.
- **Overrides** per user, team, plan or globally, kept in the database (an in-memory store for tests). Resolution order: a **locked** global override (the platform's kill switch) → user → team → plan → global → the flag's own `resolve()` (250 ms budget) → its rollout → its default.
- **Teams decide only what you let them:** with tenancy on, team and per-team user overrides apply only to flags declared `tenantOverridable: true`, so a team admin can never lift a plan gate or a lock.
- **Deterministic rollouts**: `rollout: { by: 'user', percent: 20 }` puts the same user in the same bucket on every machine (SHA-256 of salt, kind and id); raising the percent only adds users.
- **One read per request**: `Feature.forRequest(ctx)` loads every override that can apply in at most two queries and memoizes the answers for the request.
- **A JSON API** under `/api/_features`: the signed-in user's **client** flags for the browser (never server-only ones), and an admin API to list flags and overrides and to set or clear them. Deny by default.
- **Two admin screens** (flags, overrides) through the framework's screen registry, drawn by `@strutvane/ui`.
- **Events** `feature_flags.changed`, `feature_flags.cleared`, `feature_flags.purged` (each with a UUIDv7 `eventId` and the `tenantId`), one info log line per change, and `node strut features:purge`.
- **Fails safe:** if overrides can't be read, every flag answers its declared default (never a rollout a global override was holding back); a table whose migration never ran holds no rows, so code decides for it while the other table's overrides (a lock among them) still apply.

## Install

```text
node strut install:feature-flags      # --tenancy / --no-tenancy to override detection
node strut migrate
```

It writes `config/feature-flags.ts`, `app/features/index.ts` (your flags), `app/providers/features.provider.ts` (binds them), the migration (a second, per-team table when the app has tenancy) and `FEATURE_FLAGS_STORE=database` in `.env` and `.env.example`, and lists the providers and the config. With `@strutvane/auth` it adds `feature_flags` to `wildcardExclude` in `config/auth.ts` and grants no role anything. Tenancy is detected from `config/tenancy.ts` (`enabled: true` or `"enabled": true`, comments ignored). It refuses, changing nothing, when the app already has a table named `feature_flag_overrides` or `tenant_feature_flag_overrides`; when `config/tenancy.ts` sets tenancy in code it can't read (answer `--tenancy` or `--no-tenancy`); and when the migration already exists but doesn't match the app's tenancy (it prints the exact fix, for a migration that has run and one that hasn't). Running it twice changes nothing.

**Databases:** SQLite and PostgreSQL. **MySQL and MariaDB are not supported in 0.1:** user ids must compare exactly (`Ab1` is not `ab1`), their default collations fold case, and the store contract hasn't run on them yet. The store already matches every row exactly in code and refuses an override that would collide by case, but use them only after the contract run.

## App code

```ts
// app/features/index.ts
import { defineFlag } from '@strutvane/feature-flags'

export const newCheckout = defineFlag('new-checkout', {
  default: false,
  client: true,            // the browser may read it
  tenantOverridable: true, // a team admin may turn it on for their own team
  rollout: { by: 'user', percent: 20 },
})
export const checkoutTheme = defineFlag('checkout-theme', {
  variants: ['control', 'blue', 'green'],
  default: 'control',
  resolve: ({ plan }) => (plan === 'enterprise' ? 'blue' : undefined),
})
export const flags = [newCheckout, checkoutTheme]
```

```ts
import { Feature } from '@strutvane/feature-flags'

if (await Feature.active(newCheckout, { user: user.id })) { /* … */ }
const theme = await Feature.value(checkoutTheme, { user: user.id }) // 'control' | 'blue' | 'green'
const flags = Feature.forRequest(ctx)                              // cached for this request
await Feature.activate(newCheckout, { scope: 'tenant' })            // the current team
await Feature.set(checkoutTheme, { scope: 'plan', plan: 'pro' }, 'green')
await Feature.forget(newCheckout, { scope: 'user', user: 42 })
await Feature.set(newCheckout, { scope: 'global' }, false, { locked: true }) // kill switch
// A later write that doesn't name `locked` keeps the lock; unlock with `locked: false`.
await Feature.explain(newCheckout, { user: 42 })                    // { value: true, source: 'rollout' }
```

Plans come from your billing code: bind `FeaturePlanResolverToken` (a function from `{ user, tenant }` to a plan name; 250 ms budget, fails closed). Inside one team's context, naming another team is refused (`feature_flags_tenant_mismatch`); cross teams explicitly with `runWithTenant`.

## HTTP API

| Route | Needs |
|---|---|
| `GET /api/_features` | signed in (or `clientGuests: true`): `{ data: { <client flag>: value } }` |
| `GET /api/_features/admin/flags`, `…/admin/flags/{flag}` | `feature_flags.view` |
| `GET /api/_features/admin/overrides`, `…/admin/overrides/{id}` | `feature_flags.view` |
| `PUT /api/_features/admin/flags/{flag}/overrides` `{ scope, id?, value, locked? }` | `feature_flags.update` |
| `DELETE /api/_features/admin/flags/{flag}/overrides?scope=&id=` | `feature_flags.update` (idempotent `204`) |

Grant the two permissions **by exact name**: a platform role with a wildcard such as `*.update` would also reach `feature_flags.update`, and a global override switches a feature for every team. With `@strutvane/auth`, keep `feature_flags` in `wildcardExclude` in `config/auth.ts`: the installer adds it, and the app warns at boot when it is missing (for example when auth was installed afterwards).

The permission is checked (with `{ flag, scope }` as context) before any flag or override is looked up, so a caller without it can't tell what exists. Where an admin works follows the request, never the body: outside a team, global (optionally `locked`) and plan overrides (and per-user ones without tenancy); inside a team, that team's override and its users', on `tenantOverridable` flags only. A tenant admin's write to a flag that isn't `tenantOverridable` answers `403` (an undeclared flag `404`). Override ids are UUIDv7 (keep the framework's default `IdGeneratorToken`). Errors are RFC 9457 problems with stable `feature_flags_*` codes.

`node strut features:purge` removes overrides of flags no longer declared (or `--flag=a,b`). With tenancy, `--tenant=<id>` is required: run it once per team.

## Not in 0.1

Toggles on the admin screens (the framework's screens are read-only today; use the API), a cache shared across requests, an OpenFeature provider, and purging every tenant in one run. Each is listed with the framework seam it waits on in RFC-0034 §11.

## Development

```text
npm ci
npm run ci      # Biome, tsc, Vitest with coverage (SQLite and PGlite in process, no Docker), tsdown
```

## Author

Strutvane is created and maintained by **Vishwajit Mall** — [@vishwajitvm](https://github.com/vishwajitvm) · vishwajitmall50@gmail.com

Trademarks: see [TRADEMARKS.md](TRADEMARKS.md).

## License

[MIT](LICENSE) © Vishwajit Mall. See also [TRADEMARKS.md](TRADEMARKS.md).
