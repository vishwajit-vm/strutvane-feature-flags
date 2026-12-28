# strutvane-feature-flags

> **Status: 0.1 in development** (branch `feat/feature-flags-0.1`, not on npm yet). Design: hub [RFC-0034](https://github.com/vishwajit-vm/strutvane/blob/main/docs/rfcs/0034-feature-flags.md) (draft).

**Feature flags** for [Strutvane](https://github.com/vishwajit-vm/strutvane) apps, in the spirit of Laravel Pennant: typed flags declared in code, turned on per user, team (tenant), plan or for everyone, with stable percentage rollouts.

| | |
|---|---|
| Package | `@strutvane/feature-flags` |
| Needs | `@strutvane/framework` `^0.5.0` (peer) |
| License | MIT |

## What you get

- **`defineFlag`**: boolean flags and variant flags (`'control' | 'blue' | 'green'`), typed from the declaration, checked when declared.
- **Overrides** per user, team, plan or globally, kept in the database (an in-memory store for tests). Resolution order: user → team → plan → global → the flag's own `resolve()` → its rollout → its default.
- **Deterministic rollouts**: `rollout: { by: 'user', percent: 20 }` puts the same user in the same bucket on every machine (SHA-256 of salt, kind and id); raising the percent only adds users.
- **One read per request**: `Feature.forRequest(ctx)` loads every override that can apply in at most two queries and memoizes the answers for the request.
- **A JSON API** under `/api/_features`: the signed-in user's **client** flags for the browser (never server-only ones), and an admin API to list flags and overrides and to set or clear them. Deny by default.
- **Two admin screens** (flags, overrides) through the framework's screen registry, drawn by `@strutvane/ui`.
- **Events** `feature_flag.changed`, `feature_flag.cleared`, `feature_flags.purged`, and `node strut features:purge`.

## Install

```text
node strut install:feature-flags      # --tenancy / --no-tenancy to override detection
node strut migrate
```

It writes `config/feature-flags.ts`, `app/features/index.ts` (your flags), `app/providers/features.provider.ts` (binds them), the migration (a second, per-team table when the app has tenancy) and `FEATURE_FLAGS_STORE=database` in `.env` and `.env.example`, and lists the providers and the config. Running it twice changes nothing.

## App code

```ts
// app/features/index.ts
import { defineFlag } from '@strutvane/feature-flags'

export const newCheckout = defineFlag('new-checkout', {
  default: false,
  client: true, // the browser may read it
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
await Feature.explain(newCheckout, { user: 42 })                    // { value: true, source: 'rollout' }
```

Plans come from your billing code: bind `FeaturePlanResolverToken` (a function from `{ user, tenant }` to a plan name; 250 ms budget, fails closed). Inside one team's context, naming another team is refused (`feature_flags_tenant_mismatch`); cross teams explicitly with `runWithTenant`.

## HTTP API

| Route | Needs |
|---|---|
| `GET /api/_features` | signed in (or `clientGuests: true`): `{ data: { <client flag>: value } }` |
| `GET /api/_features/admin/flags`, `…/admin/flags/{flag}` | `feature_flags.view` |
| `GET /api/_features/admin/overrides`, `…/admin/overrides/{id}` | `feature_flags.view` |
| `PUT /api/_features/admin/flags/{flag}/overrides` `{ scope, id?, value }` | `feature_flags.update` |
| `DELETE /api/_features/admin/flags/{flag}/overrides?scope=&id=` | `feature_flags.update` (idempotent `204`) |

Grant the two permissions **by exact name**: a platform role with a wildcard such as `*.update` would also reach `feature_flags.update`, and a global override switches a feature for every team. With `@strutvane/auth`, add `feature_flags` to `wildcardExclude` in `config/auth.ts` (the installer reminds you).

The permission is checked (with `{ flag, scope }` as context) before any flag or override is looked up, so a caller without it can't tell what exists. Where an admin works follows the request, never the body: outside a team, global and plan overrides (and per-user ones without tenancy); inside a team, that team's override and its users'. Errors are RFC 9457 problems with stable `feature_flags_*` codes.

## Not in 0.1

Toggles on the admin screens (the framework's screens are read-only today; use the API), a cache shared across requests, an OpenFeature provider, and purging every tenant in one run. Each is listed with the framework seam it waits on in RFC-0034 §11.

## Development

```text
npm ci
npm run ci      # Biome, tsc, Vitest with coverage (SQLite and PGlite in process, no Docker), tsdown
```

## License

MIT. See [LICENSE](LICENSE) and [TRADEMARKS.md](TRADEMARKS.md).
