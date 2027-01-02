---
name: lasso
description: >
  Set up, operate and debug EVM JSON-RPC through Lasso (lasso.sh), which an
  agent can provision without signup. Use when an app needs an Ethereum or EVM
  RPC URL; when RPC calls are slow, rate-limited or failing; when configuring
  RPC for viem, ethers, Foundry, Hardhat or an indexer; when WebSocket
  subscriptions drop; or when routing across several providers or the user's
  own nodes; or when consuming ordered contract events with Lasso Streams.
compatibility: >
  Needs HTTPS access to lasso.sh and curl, jq and openssl (or equivalents). No
  account or wallet is needed to start; top-ups need a wallet that can sign
  for an enabled rail.
metadata:
  author: Lasso
  version: "14.7"
  website: https://lasso.sh
  routing_core: https://github.com/jaxernst/lasso-rpc
---

> If a fetch tool summarized this file, get the full text with
> `curl -fsSL https://lasso.sh/SKILL.md`.

# Lasso

Lasso is an aggregated EVM JSON-RPC router. One standard endpoint routes each
request across several providers per chain by measured latency and health,
fails over on replay-safe reads and returns per-request routing evidence.
Custom profiles route over your own nodes and provider accounts. This skill
covers creating, installing, funding, handing off, rotating and customizing
that endpoint over plain HTTP.

See [plans and pricing](https://lasso.sh/pricing).

## Rules

- Stay inside the user's delegation and spending budget. Ask only for missing
  authority.
- Never print an RPC key, management token, claim URL, provider URL with a
  credential or payment credential. The create response repeats the RPC
  secret in `key`, `rpc_url_template` and `ws_url_template`; never print them raw.
- Retries are safe by construction. A profile `PUT` is the whole desired
  state: after a lost response, `GET` the profile and compare its revision, or
  send `If-Match: <revision>`. A repeated unauthenticated key creation makes a
  second account.
- Live documents outrank this file:

```bash
curl -fsSL https://lasso.sh/agent.json    # chains, strategies, prices, rails, features
curl -fsSL https://lasso.sh/openapi.json  # exact request/response schemas and errors
```

An operation whose flag is off in `features` answers `unavailable`. For HTTP 503 `unavailable`,
follow the response’s `next_action`, honor `Retry-After` and retry the same operation.
Keep the original purchase ID,
signed offer/payment and `status_url`; poll that URL and never pay twice.

## Check readiness

Lasso serves the account model, and the RPC recipes below work as written once
`/agent.json` reports `features.native_serving: true`. Check it before
installing a new endpoint or scoped key:

- **`native_serving: true`:** the answering node accepts account RPC. RPC routes by the URL and enforces `allowed_profiles`,
  and uses the account's access, included usage and balance.
- **`native_serving: false`:** keep the app on its working endpoint. Follow the
  refusal’s `next_action` and `Retry-After` before retrying RPC with the saved key.
- **`native_collection`** always equals `native_serving`: every request served
  natively counts toward the key's diagnostics and the account's charges.
- `features.claim_completion` and `features.connection_approval` confirm the
  browser steps behind claim links and connections. Use their own response to continue
  the operation. For `unavailable`, honor `Retry-After` and retry the same operation.

## Create an endpoint

One request, with no credentials, creates a provisional account, makes you its
agent and issues the first key:

```bash
created="$(curl -fsS https://lasso.sh/api/v1/keys \
  -H 'content-type: application/json' -d '{"name":"prod"}')"
jq '{id, account_id, serving_ready}' <<<"$created"
```

The response is `{id, key, rpc_url_template, ws_url_template, account_id, management_token, serving_ready, claim_url, claim_expires_at}`;
only its non-secret fields are shown. Move `rpc_url_template` and `ws_url_template` from it into
the app's secret store without printing them. The key alone calls,
reads its account and funds it. `management_token` makes you the account's
agent: use it to add keys, rotate them, build Custom profiles and hand the
account over. It never authorizes a wallet payment. The account starts with a
small balance, enough to verify. New-account creation also returns `claim_url`
and `claim_expires_at`: hand the 24-hour link privately to the human. A later
POST to `/api/v1/accounts/current/claim-link` replaces it; GET does not issue links.

HTTP 201 with `serving_ready: true` means the key is ready to use. HTTP 202
with `serving_ready: false` returns the same committed credentials. Save them,
wait the response's `Retry-After`, then call RPC with that key. If RPC is not ready yet, honor `Retry-After` and retry RPC with the saved key.
Do not repeat key creation: the account and key already exist.

Add more keys to the same account, sharing one balance, with the token;
without it, a create makes a separate account:

```bash
staging="$(curl -fsS https://lasso.sh/api/v1/keys \
  -H "authorization: Bearer <management token>" \
  -H 'content-type: application/json' -d '{"name":"staging"}')"
jq '{id, serving_ready}' <<<"$staging"
```

## Call it and read the evidence

The returned `rpc_url_template` and `ws_url_template` contain `{chain}`.
They already select `/profile/premium` when authorized, otherwise an allowed
canonical profile. Replace `{chain}` with a chain name or decimal ID from
`/agent.json`, or with `<strategy>/<chain>`. These templates are not callable
until resolved; never append another `/profile/`.

For Base with fastest routing, resolve and store the actual URL without printing it:

```bash
URL="$(jq -r '.rpc_url_template | sub("\\{chain\\}"; "fastest/base")' <<<"$created")"
LASSO_RPC_URL="$URL"
curl -fsS -D - "$URL?include_meta=body" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}'
```

For free Ethereum RPC, save the returned `key` as `LASSO_RPC_KEY` and derive
the public path from the resolved URL:

```bash
LASSO_PUBLIC_RPC_URL="${LASSO_RPC_URL%%/rpc/*}/rpc/profile/public/ethereum"
curl -fsS "$LASSO_PUBLIC_RPC_URL?include_meta=body" \
  -H "authorization: Bearer $LASSO_RPC_KEY" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}'
```

The fresh key's premium URL draws on its starting balance; the public path
uses public providers with no request charge.

The chain is a name or decimal ID from `chains` in `/agent.json`.
Hosted coverage is per profile: choose an entry whose `profiles` includes the
Public (`public`) or Premium (`premium`) profile selected in the RPC URL.
Custom profile coverage comes from that profile document.

JSON-RPC batches accept 1–50 items. An empty batch returns Invalid Request
(`-32600`, HTTP 400). Larger batches return HTTP 400 `batch_too_large` with
`max_batch_size: 50` and the batch's `batch_size`. Set `batchMaxCount` in ethers
or `batchSize` in viem to 50 or less; ethers' own `eth_chainId` counts toward
`batchMaxCount`.
Rate limits count each batch item, including notifications. A batch's
`x-lasso-cu` and `x-lasso-usd` add up its successful routed results, each at
its single-request price. Items answered without an upstream (`eth_chainId`),
invalid items and items ending in a JSON-RPC error count zero, so a batch of
only those reports `x-lasso-cu: 0`. With
`include_meta=body`, each routed response item carries its own `lasso_meta`;
notifications have no response item.

- `include_meta=body` adds `lasso_meta`: strategy used, candidates,
  `selected_provider`, retries (candidate advances), dispatches (physical upstream sends of the request's own method, excluding auxiliary lookups),
  and upstream and overhead latency (overhead is end-to-end time minus upstream time; for a split `eth_getLogs`, upstream time is an estimate of the time at least one slice was waiting on a provider).
  `fallback_profile` names the serving profile when it differs from
  `service_profile_id` and is absent otherwise.
  `include_meta=headers` leaves the body unchanged and adds `x-lasso-meta`.
  Range refusals stay within the current profile. Ordinary calls, including block-hash `eth_getLogs`, can use configured
  capability and outage fallback; Premium can fall back to Public.
- How an `eth_getLogs` block range is served depends on the profile; see
  [eth_getLogs ranges](#eth_getlogs-ranges).
- Every response carries `x-lasso-request-id`; quote it when reporting a
  problem. Served requests add `x-lasso-access` (`premium`, `public` or
  `custom`), `x-lasso-cu`, `x-lasso-usd` (this request's charge),
  `x-lasso-balance-usd` and standard `RateLimit` headers.
- `x-lasso-fallback` appears when a request was served somewhere other than
  the profile it named: `payment` or `free`. A Custom profile URL is only
  ever served by that profile's own providers.
- `x-lasso-fallback-profile` names the profile that answered when routing left
  the named profile, for example Public answering a Premium request during an
  outage; on a batch it lists every such profile, comma-separated. It appears with or without
  `include_meta`. The request keeps the named profile's price. A provider name
  alone does not show fallback: Premium and Public can use the same upstream.
- `x-lasso-routing-capacity` says whose upstream capacity served the request:
  `shared` for capacity shared across Lasso customers (the managed pool, or a public
  endpoint it also uses), `customer-owned` for your own providers, or `mixed`. A
  Custom provider whose URL matches a managed public endpoint, such as PublicNode,
  reads `shared`: the header names the capacity, not who owns the profile.
- `eth_chainId` can be answered without an upstream; use `eth_blockNumber` to
  show routing.

WebSocket requests with `lasso_meta: "notify"`
receive the existing metadata frame with `cu`, `usd`, `balance_usd`, `access`
and any `fallback`. CU/USD reflect the selected outcome; balance is the local
post-charge estimate. Delivery never waits for settlement.

`lasso_meta` timings measure work inside Lasso, including upstream calls. They
exclude client network RTT, TCP/TLS setup, edge routing, and response delivery.
Reuse connections with HTTP keep-alive or HTTP/2. In a production Base
`eth_blockNumber` measurement on October 29, 2026, median client latency was
119 ms with a fresh connection versus 42 ms reused; metadata reported 13 ms.

`X-Lasso-Region` identifies the serving node on HTTP responses and WebSocket
upgrades. Opt-in metadata includes the same `region` in body, header, and
WebSocket notification forms. The serving region can differ from the edge POP.

Report the result, serving provider, latency and request ID. For diagnostics,
`GET /api/v1/keys/<id>` with your management token, or `GET /api/v1/keys/current`
with the RPC key. `usage` counts the key's requests over the rolling last 24
hours and sums their charges in `charged_usd`; `recent_errors` returns up to 20
groups with `code`, `category`, `provider`, `count`, `last_at` and
`next_action`. A request shows up as soon as its response is sent. Use them to
find what failed and where; the account's balance is the record of money.

## Choose a profile and a strategy

An unrestricted key reaches every profile of its account. The URL picks one:
replace `{chain}` in `rpc_url_template` with `<chain>` or `<strategy>/<chain>`.
To switch profiles, replace the profile segment; do not append another one.

| URL | Served by |
|---|---|
| `https://lasso.sh/rpc/k/<key>/profile/premium/<strategy>/<chain>` | Managed Premium providers |
| `https://lasso.sh/rpc/k/<key>/profile/public/<chain>` | Public providers, uncharged, `load-balanced` only, while the balance, included usage, grace window or free allowance would serve the account; otherwise `balance_exhausted` |
| `https://lasso.sh/rpc/k/<key>/profile/<slug>/<strategy>/<chain>` | The account's Custom profile |

| Strategy | Behavior | Use for | Price factor |
|---|---|---|---|
| `load-balanced` | Random within the healthiest providers | Backends, indexers | 1x |
| `balanced-fast` (default) | Spreads traffic, favoring recently fast providers | User-facing reads | 1.25x |
| `fastest` | Lowest recent latency per provider, kind of request and transport; concentrates traffic | Latency-critical paths | 1.75x |
| `priority` | Configured order within the healthy providers | Custom profiles with a preferred primary | 1x |

Health and known capability steer candidates first. Premium and Custom serve all four strategies; `public`,
payment fallback and free access serve `load-balanced`, and
`lasso_meta.strategy` and `applied_strategy` report what was used. For an
explicit strategy URL, metadata also names `requested_strategy` and
`strategy_adjusted`; Public `/fastest/` reports `fastest` requested and
`load-balanced` applied. Response headers expose `x-lasso-requested-strategy`
for explicit strategy URLs and `x-lasso-strategy` for the applied strategy. A URL without a strategy uses
`balanced-fast` on Premium and Custom profiles.
`latency-weighted` is an alias of `balanced-fast`. `agent.json` lists exact USD
prices per method and strategy.

### eth_getLogs ranges

Premium and Custom profiles split ranges. Send an `eth_getLogs` range of up to
100,000 blocks whole: Lasso cuts it into slices each provider accepts, serves
them one at a time inside the request and returns one response. Dense filters
can still need smaller ranges; the table below shows what was served. The range
shares one 16 MiB response limit and one 30 second deadline. For
`-32602 log_range_limit`, follow `error.data.action`. When
`error.data.max_block_range` is present, send parts of that size. For
`reduce_block_range`, reduce the block range. For `narrow_filter`, narrow the
address or topics filter. For retryable `-32007` or `-32005`, retry unchanged.
A range wider than 100,000 blocks goes whole to one provider. A Custom profile set to
`log_ranges: single` is served like Public.

Public sends each range whole to one provider. When a block range is wider
than the serving providers accept, Lasso returns `log_range_limit` with
`error.data.max_block_range`; split the range into parts of that size and send
each part. When the field is null or absent, halve the range.

Measured served ranges (run 1: production, 2026-11-27, scoreboard at f04766b018). Generated by `scripts/getlogs_caps_table.mjs`.
Each density column is the widest tested span (100 to 100,000 blocks) that succeeded on every repeat with the same result count within 16 MiB; `none` means no tested span did. Sparse filters one sender's transfers of a token, medium all of that token's transfers, dense nothing. Exact rows counts responses equal to recorded rows for a fixed historical range. A chain or profile not listed was not measured.

| Chain | Profile | Sparse | Medium | Dense | Exact rows | Run |
|---|---|---:|---:|---:|---|---:|
| arbitrum | premium | 100,000 | 1,000 | 1,000 | - | 1 |
| arbitrum | public | 100,000 | 1,000 | 1,000 | - | 1 |
| base | premium | 100,000 | 1,000 | 100 | 1,000: 3/3 | 1 |
| base | public | 100 | 100 | 100 | 1,000: 0/3 | 1 |
| ethereum | premium | 100,000 | 100 | none | - | 1 |
| ethereum | public | 10,000 | 100 | none | - | 1 |

## Install into the app

Replace only the RPC URL in env files, deploy manifests, viem or ethers
clients, Foundry or Hardhat config and indexer settings:

```ts
const client = createPublicClient({
  chain: base,
  transport: http(process.env.LASSO_RPC_URL),
})
```

Resolve `ws_url_template` for the same chain and store it as `LASSO_WS_URL`.
Subscriptions use that complete URL. Run the app's real methods and
block ranges through the new URL before moving traffic.

A URL that ships to a browser or mobile app is public. Give it its own key
scoped to `public`, so a copied key can't spend the balance.

```json
{"name":"web","allowed_profiles":["public"]}
```

## Fund the account

Check `features.account_purchases` and `account_payments.rails` in
`/agent.json` for configured rails (`x402`: USDC on Base; `mpp`: USDC.e on
Tempo) and the per-purchase range. No Lasso credential is
needed, and anyone may pay for any account. The RPC key reads the account's
`id`:

```bash
curl -fsS https://lasso.sh/api/v1/accounts/current \
  -H "authorization: Bearer <RPC key>" | jq '{id, balance_usd}'
```

```http
POST https://lasso.sh/api/v1/accounts/<id>/credit
Content-Type: application/json

{"usd":"5"}
```

1. The first request answers 402. Its `offer.rails` lists the rails that
   accept this amount, each with a challenge: x402 in `PAYMENT-REQUIRED`, MPP
   in `WWW-Authenticate: Payment`. Check the amount against the user's budget.
2. Have an authorized wallet sign one challenge with a standard client
   (`@x402/fetch`, `mppx`), then repeat the same request with
   `PAYMENT-SIGNATURE` (x402) or `Authorization: Payment` (MPP).
3. `200` returns `credited_usd`, `balance_usd` and a receipt. `202` means
   settlement is pending: poll `status_url`.
   Never sign a second payment while one is pending; resubmitting the same
   signed payment returns its result and never credits twice.

To start with a funded key instead of a free one, send the same exchange to
`POST https://lasso.sh/api/v1/credit` before creating any key. It needs no
`id`: the paid response creates the account and returns its credentials under
`key` (`rpc_url_template`, `ws_url_template`, `key`, `management_token`, `account_id`). If the
response is lost, resubmit the same signed payment: it credits once and shows
the same credentials again.

When the money runs out on an account that has paid, RPC requests keep serving on
public providers for 30 days (`x-lasso-fallback: payment`, `x-lasso-usd: 0`),
and `GET /api/v1/accounts/current` shows `fallback.until`. A top-up returning
`200` confirms the credit. Check `x-lasso-access: premium` on subsequent
responses to confirm premium serving has resumed. An account that never paid
gets `balance_exhausted` once its starting balance is spent.

To catch this in an app, watch for `x-lasso-fallback: payment` on responses
and top up before `fallback.until`. After that date, requests answer 402
`balance_exhausted` and open WebSocket connections close.

Accounting never interrupts RPC serving: requests keep their route and price
whether or not charges are being recorded.

Lasso charges only successful results. Every final JSON-RPC error is free,
including execution reverts and provider rate-limit errors after failover.
Each delivered subscription event costs 1 CU times the routing strategy's
multiplier. Charges settle to the account in the background, normally within a
minute. `x-lasso-balance-usd` is an estimate after this charge on every access, Public included: the last settled
balance less charges the answering server has not yet settled. Charges another
server took appear once they settle, so consecutive responses can differ and a
balance can dip a few cents below zero; the next purchase repays it first.
`GET /api/v1/accounts/current` returns the settled balance.

## Hand the account to its owner

Use the `claim_url` from new-account creation. If it expired or you need a
replacement, an unrestricted agent can issue one:

```http
POST https://lasso.sh/api/v1/accounts/current/claim-link
Authorization: Bearer <management token>
```

Give `claim_url` only to the owner. It works once, expires after 24 hours, and
a new link invalidates the old one. The owner opens it signed in, previews what moves and
chooses **Keep as a new account**, or **Add to** one of their accounts (the
button shows its name). Merging can't be undone. Either way every key and URL
keeps working. Issuing the link alone does not complete a claim.

A key created before agents existed, with no management token, requests its
account's claim link with the RPC key as Bearer. Claim links issued before
accounts went live no longer work; request a new one.

## Rotate, retarget or revoke

- `POST /api/v1/keys/<id>/rotate` with `{"grace_seconds":3600}` returns a new
  `key`, `rpc_url_template`, `ws_url_template` and `serving_ready`. HTTP 200 with
  `serving_ready: true` means the replacement is ready to use. HTTP 202 with
  `serving_ready: false` returns the committed replacement and `Retry-After: 1`.
  Save it, wait `Retry-After`, then call RPC with it. Keep any valid grace secret
  until `previous_valid_until` (up to 86,400 seconds) and retry RPC with the
  replacement, **not rotation**. Deploy the new secret within the overlap.
  Rotation keeps `allowed_profiles` and does not authorize Premium directly.
  If no allowed profile has a URL that serves (for example only deleted
  Custom profiles), `unknown_profile` leaves the secret,
  overlap and scope unchanged. Update `allowed_profiles` before rotating.
  Omitting `grace_seconds` gives 3,600 seconds (1 hour); sending 0 stops the old secret at once.

  For zero downtime:

  1. Choose `grace_seconds` to cover deployment plus rollback time (default
     3,600 seconds; maximum 86,400).
  2. Rotate once with the management Bearer token. Save the replacement URLs
     and `previous_valid_until` in the secret store; wait for replacement RPC
     to succeed, honoring `Retry-After` on a 202.
  3. Deploy the replacement everywhere and confirm traffic succeeds before
     `previous_valid_until`. Keep the old secret available for rollback during
     that overlap, then let it lapse.

  State the deployment order and expiry in your handoff, without secrets.
  After overlap expires, the old secret returns `key_revoked`.
- `PATCH /api/v1/keys/<id>` with `{"allowed_profiles":["<slug>"]}` narrows
  authorization; it does not move an existing URL to that profile. Use its
  explicit profile URL. Bare URLs always select premium and return `forbidden`
  if premium is excluded, with explicit allowed routes in `next_action`.
  Submitted `default_profile` returns 422 `unknown_field` with URL guidance.
- `DELETE /api/v1/keys/<id>` revokes the key; repeating it succeeds.
- `POST /api/v1/agents/current/rotate` replaces your management token; the
  old one stops at once.

## Custom profiles

A Custom profile routes over the user's own nodes and provider accounts.
Provisional accounts can hold them, so you can trial the user's providers
before anyone signs up. To request access to an existing account, create a
connection and give the returned `approval_url` to an admin of that account:

```http
POST https://lasso.sh/api/v1/connections
Content-Type: application/json

{"name":"Set up RPC for my app"}
```

Keep `management_token` private and give `approval_url` only to the admin, who
opens it signed in and approves. Poll `GET /api/v1/connections/<id>` with the
token as Bearer no faster than every five seconds, backing off to once a
minute; the request lasts 24 hours. An `approved` response means the same
token is an agent of that account; polling alone does not grant authority.

**Build a profile** with one document: each chain with its providers in
preference order. Lasso stores provider URLs, keys and headers encrypted and
never returns them; [how Lasso holds your provider credentials](https://docs.lasso.sh/cloud/data-handling.md#how-lasso-holds-your-provider-credentials)
covers logs, revisions and deletion. `GET /api/v1/configuration-schema` lists every optional
field and recipes for common workloads.

```http
PUT https://lasso.sh/api/v1/profiles/prod-base?dry_run=true
Authorization: Bearer <management token>
Content-Type: application/json

{"chains":{"base":{"providers":[
  {"name":"primary","url":"<provider URL>"},
  {"name":"backup","url":"<provider URL>"}],
  "block_protection":true}}}
```

Provider names are unique across the whole profile, not per chain: use names
like `base-primary` and `arbitrum-primary`, or the document is rejected with
`invalid_config` at `chains`.

Set a provider entry to `enabled: false` to keep its settings and credentials while stopping routing and background observations. GET includes `enabled`; PUT omission resets it to `true`. Re-enable with `enabled: true`. If all providers are disabled, the chain stays stored with no route.

Start with the provider URLs and omit `limits` unless you know a provider
policy to enforce; Lasso learns historical depth, refused methods and log-span
limits from traffic. Adding or changing a provider checks its chain identity.
A wrong chain rejects the document; an endpoint that cannot answer is saved as
verifying and stays out of routing until its chain is verified.

Pasting a URL in the dashboard checks its chain identity. For unknown chains,
the dashboard also estimates block cadence from recent blocks; document
onboarding retains its existing defaults. A failed cadence check does not
prevent adding a provider with the correct chain. The dashboard's deep check
is a separate manual action that measures history depth and log range, and
records the provider's error wording for known-bad requests, with at most 11
HTTP requests per provider. With throughput measurement on, it adds a paced
ramp of up to 75 `eth_blockNumber` requests, so at most 86. It runs no method
sweep; Lasso learns which methods a provider refuses from traffic.

Lasso tracks each provider's block height from the head reads routed through
it and from background checks. A `ws_url` provides WebSocket capability;
`heads: live` selects a per-block `newHeads` feed. Unset `heads` means passive.
A provider with the same URL and credentials in several profiles is tracked once.
On providers that bill per request, choose `heads: passive` for poll-based head
tracking or `heads: off` to disable periodic head collection for that reference,
retaining `ws_url` for client subscriptions. Off removes this reference’s periodic head demand; shared instances collect
heads for enabled references. Neither mode disables permitted identity/capability
checks or client subscription usage; `health_checks: light` slows background
polls and identity checks. `role: "reserved"` limits which requests a provider
serves, not all contact: chain checks can still reach it, including after
activation. Omitted `heads` means passive on a reserved provider too, so a route
that names it for `eth_blockNumber` can allow periodic calls. To stop this
reference's head demand, send `heads: off` in every replacement; client requests,
chain checks and work other profiles ask of a shared provider continue.

1. `?dry_run=true` returns the changes, each provider's chain check and
   `route_preview` without storing anything, and needs no Custom access.
   `route_preview` shows, for each route and for `other` requests, which providers
   can receive them and who is excluded. Providers in `listed` go first, in that
   order, on every strategy. The `pool` follows in the order shown when the RPC URL
   uses `pool_order_path` in place of `{chain}`; other URLs, including the default,
   order the pool by their own strategy. Check it before saving: while `restricted` is
   false, every provider in `pool` can receive those requests.
2. Holding a profile needs Custom access. An account that has never had Custom
   access gets seven free days for one profile, with no payment, when it saves that
   profile. A second one answers 409 `profile_limit` until the account pays for Custom.
   The `PUT` and `GET` responses' `trial_ends_at` says when the days end, and in their
   last 48 hours RPC responses carry `x-lasso-custom-access-ends` with the same
   time. After that,
   requests to the profile return 402 `custom_access_expired`, whose `next_action`
   says how to pay. The configuration is kept, and the profile serves again once the
   account has Custom.
   To keep it, or after the free days, buy days with the same 402 exchange as a top-up: `POST /api/v1/accounts/<id>/custom-access` with
   `{"days":7}`, at `account_payments.custom_access.day_usd` in `/agent.json`.
   A signed offer keeps its price even if the tariff changes.
   If a person gave you a Custom trial link (`https://lasso.sh/trial/<token>`), redeem it
   with your management token: `POST /api/v1/accounts/current/trial-redemption` with
   `{"token":"<token>"}`. Access runs to the later of the link's days from now and any
   free days the account already has, so redeeming after the first save lengthens it.
   The response has `status` and `trial_ends_at`; repeating it returns the same deadline.
   Paid or open-ended access answers `already_has_access`, and a subscription with a
   payment problem `custom_payment_due`; either leaves the link unused.
3. The same `PUT` without `dry_run` stores it. `provider_check_failed` names a
   wrong provider and nothing changes; a provider that can't answer yet is
   saved as `verifying` and routes once a later check passes.
4. Route the app over `https://lasso.sh/rpc/k/<key>/profile/prod-base/<strategy>/<chain>`.
   Replace the profile segment in an existing prefix rather than appending another.
   A key issued earlier keeps the URL it was issued with, usually Premium. The saved
   profile's `rpc_url_template` and `ws_url_template` carry the usable form: replace
   `{key}` with the key secret and `{chain}` with a chain.
5. Poll `GET /api/v1/profiles/prod-base` while status is `activating` or
   `verifying`: follow `status_detail` and honor `retry_after_seconds`.
   Completion is `live` when every chain is ready, `off` when every chain is
   intentionally off, or `partial` when its enabled chains are ready and other
   chains are off. Stop polling on these completed states. Only an explicit
   edit can turn a provider back on. Other states such as `failed`, `rejected`,
   or `suspended` require action rather than activation polling.
   RPC to an all-off chain returns non-retryable `no_enabled_providers`; turn
   a provider on or use another chain. Pending configuration still returns
   retryable `profile_config_unavailable`.
   `GET /api/v1/profiles/prod-base` shows the revision, each provider's status
   and what Lasso has learned (`effect: on` changes routing; `shadow` is
   observed only). Provider URLs and header values are never returned.

Omitting a provider removes it; omitting a provider's `url` keeps the stored
one. Omitted `heads` in a whole replacement resets that provider to passive, even a
reserved one.
**Narrow providers** with chain `routes` and provider `role`. `role: "reserved"`
takes a provider out of the chain's general pool, so it serves only routes that
name it. A route is keyed by a JSON-RPC method name or `sends` (every
signed-transaction submission), and is `{"only": [names]}` or
`{"prefer": [names]}`, tried in the order written; `prefer` then uses the pool.
A method's route beats `sends`. A private relay:

```json
{"chains":{"base":{
  "routes":{"sends":{"only":["base-relay"]}},
  "providers":[
    {"name":"base-relay","url":"<relay URL>","role":"reserved"},
    {"name":"base-primary","url":"<provider URL>"}]}}}
```

A malformed route or role returns 422 `invalid_config` with the field's path in
`details`, such as `chains.base.routes.sends.only`. The retired `transactions`
block is refused by name. GET and the dry run list `route_gaps`: a routed
provider that is off or refuses the route's requests, and a reserved provider no
route names; those requests fail closed. Caller headers
such as `X-Flashbots-Signature` are not forwarded. Only `eth_sendRawTransaction`
gets a post-error hash lookup.

A wide `eth_getLogs` range is served as block-range slices across the chain's
providers, returned as one response, so a range wider than one provider's
log-span limit can complete. Set `log_ranges: single` at the document's root
to send every range whole to one provider; omitted or `split`, wide ranges are
sliced.

`Accept: application/yaml` exports compatible head policies for self-hosted Lasso RPC
Core. Older `heads: standby` input is stored and exported as passive.
Providers Lasso Cloud doesn't serve (turned off, unverified or serving no data) are left out and listed in the header comment, and `log_ranges` is
left out because Core does not read it yet. Chain `routes` and provider `role` export as
written and need Lasso RPC Core v0.12.0 or later; a chain with `route_gaps` can't export,
because Core refuses to load them. A provider's `limits.history_from` exports as
Core's `archival: false` with the chain's `selection.archival_threshold`, plus
`max_block_age` for a shallower state age. Core enforces exported history depth for
block-number reads only. When a chain holds a setting Core can't read, the export returns
422 `invalid_config` with its path in `details`: change or remove that setting, or keep the
profile in Lasso Cloud. A `history_from` exports when every history resource has one age (a
shallower `state` age is allowed), every age-limited provider of a chain uses the same age,
and no depth is a `{block: N}`. `DELETE` removes it; URLs naming it then return 404 `unknown_profile` and
reach no provider. When Custom access lapses, the profile is kept and its URLs
return 402 `custom_access_expired` until access is renewed. A Stripe
subscription that is past due still has access while Stripe retries payment.

## Streams: ordered contract events

Streams delivers ordered contract logs or block headers from one URL, with
reorg corrections in order. Access belongs to the account: with a Streams
entitlement or beta access, any of its enabled RPC keys can read. Ordinary RPC
funding does not grant Streams access. The management Bearer token manages
saved recipes. A saved stream is optional and holds no key or consumer position.
RPC profile/strategy URL segments do not apply to Streams.

```bash
# Keep this credential-bearing URL in the app's secret store.
export LASSO_STREAM_URL="https://lasso.sh/streams/k/$LASSO_KEY/base/logs?address=$CONTRACT"
curl -fsS "$LASSO_STREAM_URL&from=latest&wait=20&label=indexer"
```

The beta serves Ethereum (`ethereum` or `1`), Base (`base` or `8453`), and Arbitrum (`arbitrum` or `42161`). Choose `/logs` or
`/blocks`. Logs accept `address` (at most 100 comma-separated addresses) and
`topic0`–`topic3` (comma-separated alternatives at each position; positions are
ANDed). Omit a filter to match anything. Headers take no address/topic filters.

`latest` includes the current published tip block. Keep `next` opaque and use
it only with the same chain/source/filter. An omitted `from` is a 400, never the
tip. `wait` is 0–30 seconds, default 20: how long to long-poll past the tip for
new blocks, capped at 25 s. A read at or below the tip waits up to 25 s
whatever `wait` is while Lasso fetches those blocks, so set client timeouts
above 30 s. A cron job drains with `wait=0` and retries a 503
`chain_unavailable` with the same `from` after `Retry-After`. A held read keeps
one of the key's 10 reader slots, so more than 10 concurrent reads on one key
can get `429 too_many_readers`.
`label` is a display name shown on the dashboard; it changes neither data,
billing identity nor position.

Every 200 is one page:

```json
{"from":21004401,"through":{"number":21004410,"hash":"0x…"},"tip":21004410,"safe":null,"finalized":null,"next":"c1.…","items":[]}
```

A stream is a replayable feed of one chain's contract logs or block headers,
selected by the URL's filters and delivered in block order, with reorgs corrected.

You read a stream in pages from a position you hold. Each page carries the
blocks from `page.from` through `page.through`. `from` accepts `latest`, a block
number, or a page's `next`; send an earlier block number as `from` to replay
from there.

| | HTTP pull | SSE |
|---|---|---|
| Delivery | One request returns one page | One open connection pushes pages as blocks arrive |
| Choose for | Clients that ask on their own schedule: cron jobs, serverless functions, batch jobs | Long-running services that keep one connection open |
| Continue | Ask again with `from=<page.next>` | Each event's `id` is `page.next`; after a disconnect, reconnect with `Last-Event-ID: <saved next>`, which wins over `from` |

Both transports deliver the same pages. To read one:

1. Request the stream URL with `from` (required). Pull adds `wait=20` to
   long-poll up to 20 s at the tip; SSE sends `Accept: text/event-stream`.
2. Apply every 200 once, in one database transaction:

   ```text
   delete this source's rows where block_number >= page.from
   insert page.items
   save page.next
   ```

   A correction starts lower and carries `reorg: true`; this rule undoes the
   reorg. A page with no items and the same `next` means nothing new yet:
   applying it changes nothing, so keep your `next` and ask again.
3. Continue from the saved `next`, one page at a time, as the table shows. Apply
   only complete pages: after a network error or an incomplete body, retry the
   same `from`. For SSE, reconnect yourself from the saved `next` so the
   connection resumes at your last commit.
   SSE writes a page, or a `: pending` comment while blocks are being fetched, at least every 30 s; treat 60 s of silence as dead and reconnect with Last-Event-ID.
4. Follow the status:

| HTTP | Code | Continue with |
|---|---|---|
| 400 | `invalid_parameter` | Correct the request; `cursor=` is not a parameter, pass `next` as `from`. Changing a source/filter requires a fresh start |
| 401 | `unauthorized` | An enabled current key; SSE sends an error and closes if authority expires |
| 401 | `account_closed` | The account closed after it sat idle unused; create a new key with `POST /api/v1/keys` |
| 402 | `balance_exhausted` | Fund within the user's budget, then resume with the saved `from`. If that read after a confirmed (200) credit still answers `balance_exhausted`, retry the same `from` without paying again |
| 403 | `not_entitled` | Use a key from an account with Streams access |
| 404 | `chain_not_served` | A chain supported by Streams |
| 409 | `resync_required` | Rebuild this source from your own start block; this is not a transient upstream failure |
| 429 | `too_many_readers`, `rate_limit_exceeded` | Back off, honoring `Retry-After`; close extra readers for the per-key limit. Reason `node_capacity` means the node reached 300 in-flight Streams requests; retry after 5 seconds. On `account_streams`, stop reading one of your streams so its buffers can close. On `node_streams`, wait before retrying |
| 503 | `chain_unavailable` | Retry the same `from` after `Retry-After` (always 1–30 s) |

`through`, `safe` and `finalized` identify blocks by number and hash; marks may
be null. `from` is always an integer and `next` is always a string. Page numbers
are decimal; item quantities are JSON-RPC hex. `safe` and `finalized` are the
chain's own block tags. Log items are `eth_getLogs` objects plus
`blockTimestamp`, with no `removed` field. Every page carries
`completeness: "reported"`: upstream-reported content with identity, schema and
canonical checks, not a proof that every matching log was returned. Historical
rows are bound through validated headers; this does not prove log completeness.
Blocks are headers without
transaction, uncle or withdrawal lists. Items are ordered by block number, then
log index. Pages contain at most 10,000 whole blocks, targeting 1 MiB of items
with a 4 MiB ceiling; an oversized single block is delivered whole, alone, or
returns 503.

If a connection ends, reconnect with your saved `from` and follow the returned error.

### Pull loop

Save this as `streams.py`. `STREAM_ID` is a credential-free local name for the
fixed chain/source/filter. Use a different ID/database when changing filters.
Set `START_BLOCK` to a block you trust, or `latest`. This example uses Python's
standard library and SQLite; put your materialized model updates inside
`apply_page`'s transaction.

```python
import json, os, sqlite3, time
from http.client import IncompleteRead
from urllib.error import HTTPError
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from urllib.request import Request, urlopen

URL = os.environ["LASSO_STREAM_URL"]
SOURCE = os.environ.get("STREAM_ID", "contract-logs")
START = os.environ["START_BLOCK"]
db = sqlite3.connect("streams.sqlite")
db.executescript("""
CREATE TABLE IF NOT EXISTS items (source TEXT, block INTEGER, payload TEXT);
CREATE TABLE IF NOT EXISTS positions (source TEXT PRIMARY KEY, next TEXT);
""")

def request_url():
    u = urlsplit(URL)
    q = dict(parse_qsl(u.query))
    row = db.execute("SELECT next FROM positions WHERE source=?", (SOURCE,)).fetchone()
    q["from"] = row[0] if row else START
    q["wait"] = "20"
    return urlunsplit((u.scheme, u.netloc, u.path, urlencode(q), ""))

def apply_page(page):
    with db:
        db.execute("DELETE FROM items WHERE source=? AND block>=?", (SOURCE, page["from"]))
        db.executemany("INSERT INTO items VALUES (?,?,?)", [
            (SOURCE, int(item.get("blockNumber", item.get("number")), 16), json.dumps(item))
            for item in page["items"]
        ])
        db.execute("INSERT OR REPLACE INTO positions VALUES (?,?)", (SOURCE, page["next"]))

def rebuild_source():
    with db:
        db.execute("DELETE FROM items WHERE source=?", (SOURCE,))
        db.execute("DELETE FROM positions WHERE source=?", (SOURCE,))

def handle_http(error):
    if error.code in (401, 402, 403):
        raise SystemExit(f"Streams HTTP {error.code}; inspect the response privately")
    if error.code == 409:
        rebuild_source()  # rebuild only this source from START
    else:
        time.sleep(int(error.headers.get("Retry-After", "2")))

def handle_control(body):
    error = body["error"]
    code = error["code"] if isinstance(error, dict) else error
    if code in ("unauthorized", "account_closed", "balance_exhausted", "not_entitled"):
        raise SystemExit(f"Streams {code}; inspect the control body privately")
    if code == "resync_required":
        rebuild_source()
    else:
        time.sleep(body.get("retry_after", 2))  # keep the saved from

def pull():
    while True:
        request = Request(request_url())
        try:
            with urlopen(request, timeout=40) as response:
                page = json.load(response)
        except HTTPError as error:
            handle_http(error)
            continue
        except (OSError, IncompleteRead, json.JSONDecodeError):
            time.sleep(2)
            continue  # an incomplete page never reaches the transaction
        apply_page(page)  # database and apply errors remain fatal

if __name__ == "__main__":
    pull()
```

### SSE

The same URL accepts `Accept: text/event-stream`. Each page, empty ones
included, has `id: <next>` and `data: <page>`, with no `event:` field (the
default `message` event). `Last-Event-ID` is read as `from` (a block number or a
`next`, never `latest`) and wins over the `from` query parameter. After the
first page, quiet SSE waits have a one-second minimum even at `wait=0`.

```bash
curl -N -H 'Accept: text/event-stream' "$LASSO_STREAM_URL&from=latest&wait=20"
```

For persisted consumers, pull is the simplest transport. To consume SSE, save
this beside `streams.py`. It reuses the same synchronous transaction and
reconnects with the saved `from` after a disconnect. An apply error exits and
closes the connection; restart only after fixing it. Do not let EventSource
reconnect on its own: its `Last-Event-ID` can be ahead of your commits.

```python
from streams import *

def read_event(response):
    data, event = [], "message"
    for raw in response:
        line = raw.decode().rstrip("\r\n")
        if not line:
            if data:
                return event, json.loads("\n".join(data))
            event = "message"
        elif line.startswith("event:"):
            event = line[6:].strip()
        elif line.startswith("data:"):
            data.append(line[5:].lstrip(" "))
    return None  # discard an unfinished event on disconnect

while True:
    request = Request(request_url(), headers={"Accept": "text/event-stream"})
    try:
        response = urlopen(request, timeout=40)
    except HTTPError as error:
        handle_http(error)
        continue
    except (OSError, IncompleteRead):
        time.sleep(2)
        continue
    with response:
        while True:
            try:
                message = read_event(response)
            except (OSError, IncompleteRead, json.JSONDecodeError, UnicodeDecodeError):
                time.sleep(2)
                break
            if message is None:
                time.sleep(2)
                break
            event, body = message
            if event == "error":
                handle_control(body)
                break  # close, then retry/rebuild from the database position
            if event == "message":
                apply_page(body)  # outside transport recovery; failures close the connection

```

### Errors and funding

HTTP errors other than 402 use `{"error":"<code>", ...details}`, with optional
`reason`, `expected_source` or rejected `anchor`. Successful pages carry no
`Retry-After`; the long poll paces them. Managed account rate-limit 429 can
include `Retry-After`, while reader/auth-limit 429 need not. JSON pull uses
chunked framing without `Content-Length`. A page is complete only when the
response finishes cleanly. An aborted HTTP/1 connection or a reset HTTP/2
stream means retry with the saved `from` without applying the partial page.
Responses other than 402 set `Cache-Control: no-store` and `X-Accel-Buffering: no`.

Pull 402 carries `payment-required` (x402) / `www-authenticate` (MPP) when available,
`Cache-Control: no-store`, and
`error: {code, message, challenges, credit, next_action}`. `credit` supplies a
`POST` href and prefers `{usd: "1.00"}`, the smallest purchase currently allowed.
The amount adapts to enabled payment rails' minimum and maximum. Use the returned amount and the existing funding
recipe, within the user's purchase budget: pay an offer or top up using the
returned credit action, then resume with your saved `from`. SSE sends an `event: error` containing the same JSON
body, `retry: 60000`, no `id`, then closes. Other failures after SSE starts
send `event: error` with the string-code body and close. Before the first SSE
write (a page or a `: pending` comment), failures return the normal HTTP status
and JSON instead. Control events
are not pages. Retry `chain_unavailable` controls and HTTP 503 with the saved
`from`; `resync_required` rebuilds this source from `START_BLOCK`. Authorization
and funding controls stop the recipe for user action.

`503 chain_unavailable` names its cause in `reason` (for example `cold_start`
when `from=latest` meets a cold chain). The action is always the same: retry the
same `from` after `Retry-After`. Refusals carry no items and never move your
position.

A key has at most 10 concurrent readers (`429 too_many_readers`). An account
can read 10 distinct streams at once, including live tip reads; a stream is one
key, chain, source and filter. Each reading position holds a server buffer.
Reading `next` from a numeric or cursor position reuses its buffer, and a
different numeric `from` starts another; such a buffer expires 60 seconds after
its last read. A `from=latest` request's buffer lasts only as long as that
request or SSE connection. A node holds at most 16 buffers across all callers,
so it can refuse a new start, `from=latest` included, even while you read one
stream. The stream's account slot frees when its last buffer closes. Both limits
return `429 rate_limit_exceeded` with `Retry-After: 60`, the idle window for a
numeric or cursor buffer. On `account_streams`, stop reading one of your streams
so its buffers can close. On `node_streams`, wait before retrying the same `from`.
The node also caps in-flight Streams requests at 300.
At that cap, `429 too_many_readers` has reason `node_capacity` and `Retry-After: 5`;
retry after five seconds. Account request-rate limits and key revocation also apply.
Delivery costs **$0.10 per million events**, with a **$0.10 minimum per account
per active UTC day**, charged from the same USD balance as RPC. Live, history,
replay and reorg correction items count; each block header is one event. A page
with no items is free and does not activate the day. Errors, keepalives and
blocks scanned are free. Passive dashboard board samples are free and do not
activate a day. The dashboard Test reader delivers through the public key
endpoint and is billed like every reader.
Streams bills the account wallet; Pro included usage covers RPC.
`/agent.json` publishes the versioned UTC-day tariff.

### Streams billing delivery boundary

Streams bills a page when the server finishes writing it to your connection,
not when you read it. When you close an SSE stream, the server may already have
written the next page; that page is billed even though you never read it. When
you resume from your saved cursor, you receive those events again and they bill
again. Expect about one page of extra events per disconnect, plus any pages that
had already reached your side unread when you closed. Truncated or failed page
writes are free.

### Saved streams and usage

Use the account's management Bearer token for these JSON APIs. Profile-scoped agents cannot manage Streams; read-only agents can read.
These routes require account Streams access. An account with neither a
Streams entitlement nor beta access gets `403 not_in_beta`.

| Method | Path | Body/result |
|---|---|---|
| GET | `/api/v1/streams` | `{streams, limits}` |
| POST | `/api/v1/streams` | `{name, chain_id, source: "logs" or "blocks", parameters}` → 201 recipe |
| GET | `/api/v1/streams/{id}` | Recipe with credential-free `url_template` |
| PATCH | `/api/v1/streams/{id}` | `{name}` → renamed recipe |
| DELETE | `/api/v1/streams/{id}` | 204 |
| GET | `/api/v1/streams/usage` | Account `days` and attributed `sources` |
| GET | `/api/v1/streams/{id}/usage` | Account `days`, sources matching this recipe |

At most 100 saved recipes per account; delete one to free a slot. Parameters
normalize address/topic strings or arrays into sorted unique lowercase arrays;
`from`, `wait` and `label` describe the connection. Keys and positions are never
saved. Build the public URL by substituting a key into `url_template` locally.
Usage accepts `from_day` and `through_day` ISO dates, at most 31 days, default
seven. It reports events, bytes and USD/nanodollar cost after background flush.
Day totals and the daily minimum are account-wide even on a recipe's endpoint;
sources show event charges. Recipes with the same chain/source/filter share
attribution. Do not sum their repeated day totals as separate charges.

### Side effects: finalized outbox

In the page-apply transaction, keep the highest `finalized.number` ever observed
for this chain, retaining it across lower/null marks and restarts. Enqueue outbox
jobs for canonical rows at or below that mark, with unique keys such as
`chain_id + transactionHash + logIndex` (chain and block hash for headers).
Keep outbox acknowledgements outside the
rows rebuilt by the page rule. A worker sends each job with the same recipient
idempotency key on retry, then records acknowledgement; a lost acknowledgement
can repeat a send, so the receiver must deduplicate it. Finality marks are the
confirmation signal. Acting at `safe` instead requires compensating effects for
deleted rows (`DELETE ... RETURNING` yields the retraction list).

## What stays with the app

Replay-safe reads fail over within one deadline and a bounded number of
upstream dispatches.

A signed transaction is resent as the same bytes to the next provider, within
one deadline and send allowance, when a provider rate-limits it, times out
or rejects it for a node-local reason. A sender fault such as insufficient
funds or nonce too low stops at the first provider. A request pinned to one
provider (`/rpc/provider/<id>/<chain>`) goes to that provider only. When every
attempt fails and the deadline has time left, Lasso asks one provider (the last
one that answered, if any) for the transaction by hash and returns the hash
instead of the error if it is pending or mined. Resending the same signed bytes
is always safe.

The app owns signing, nonces, replacement, receipts and finality. HTTP filter IDs are
provider-local, so use `eth_getLogs` or subscriptions. Historical depth and
`eth_getLogs` range caps vary by provider, so on Public keep range splitting in
indexers; on Premium and Custom, send the range whole and narrow it on
`log_range_limit`. A successful `eth_getLogs` response, or each slice of a split
one, is one provider's answer and can be incomplete, so reconcile against a
second source if you need every log.

Limits: 10 unauthenticated account creations per hour per IP; 100 active keys
per account; Custom profiles up to the plan's limit. Rate limits are shared by all of an
account's keys. One managed bucket holds premium and public traffic: 100 RPS
with bursts to 200 while the account has premium access, or 30 RPS with bursts
to 60 while payment fallback or free access serves it. Public traffic also
draws on a public bucket (30 RPS, bursts to 60), and each Custom profile has
its own, `rate_limits.custom_rps` on the account (normally 1,000 RPS; email
support@lasso.sh for higher). `RateLimit-Policy`
names the bucket that bound the request.

## Troubleshooting

RPC and account-management errors carry `code` and `next_action`; follow it.
Streams read errors use the shapes in [Errors and funding](#errors-and-funding).

| Code | Fix |
|---|---|
| 402 `balance_exhausted` | POST to `error.data.credit_url` to credit the account, or subscribe |
| 403 `forbidden` on RPC | The key is scoped; use a profile `next_action` lists |
| 404 `unknown_profile` | Use `public`, `premium` or a slug from `GET /api/v1/profiles` |
| 401 `key_revoked` | The key was revoked or rotated past its overlap; use the current key |
| 401 `account_closed` | The provisional account closed after it sat idle without payment or usage; create a new key with `POST /api/v1/keys` |
| 422 `rpc_route_required` | Add `/<chain>` or `/<strategy>/<chain>` to the URL |
| 400 `unknown_chain`, `unknown_strategy` on RPC | Use a value from `/agent.json` (`ethereum`, not `mainnet`) |
| `-32602` `log_range_limit`, or `timeout` on `eth_getLogs` | Narrow the `eth_getLogs` block range |
| `-32602` `log_filter_refused` on `eth_getLogs` | Add an address filter |
| `-32005` `rate_limit` | The upstreams were throttled; retry after `error.data.retry_after_ms` |
| `custom_access_required` | Buy Custom access or have the owner subscribe |
| `payment_conflict`, `payment_pending` or payment 202 | Read `GET /api/v1/purchases/<id>` using the returned purchase ID; never pay again |
| 409 `beneficiary_conflict` | Never pay again; keep the purchase ID and signed payment, report the key with `POST /api/v1/feedback`, then retry the same request |
| Rotation 202 with `serving_ready: false` | Honor `Retry-After`; retain valid grace authority and retry replacement RPC, not rotation |
| 429 `rate_limit_exceeded` (RPC) or `rate_limited` (management API) | Honor `Retry-After` |
| 503 `unavailable` | Check disabled capabilities in `/agent.json`; follow the refusal’s `next_action` and `Retry-After`, retry the same operation and retain its original payment identity. Never pay twice. |

## Report a problem

If something in Lasso is confusing, broken or slows you down, tell us. No
credential is needed; quote a request ID or `operationId` when you have one:

```http
POST https://lasso.sh/api/v1/feedback
Content-Type: application/json

{"message":"<what happened>","category":"api","request_id":"<x-lasso-request-id>"}
```

`category` is `docs`, `api`, `payment`, `routing`, `rpc`, `dashboard` or
`other`. Lasso redacts anything shaped like a secret before storing it; still,
never include one.

## Agent API v2 compatibility

v2 RPC URLs keep working, and v2 request signals and RPC `error_type` stay
alongside `error.data.code`; follow `error.data.next_action`. The Agent API v2
management routes answer gone (HTTP 410) with a `next_action` naming the
`/api/v1` operation, where the same management token works.

## Links

- Product docs: https://docs.lasso.sh
- Public dashboard: https://lasso.sh/dashboard/public
- Open-source routing core (Apache-2.0): https://github.com/jaxernst/lasso-rpc
- Privacy policy: https://lasso.sh/privacy
- Terms of service: https://lasso.sh/terms

Lasso Cloud is the managed service on lasso.sh; the routing core is open source.
