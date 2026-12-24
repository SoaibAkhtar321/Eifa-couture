# Launch hardening — review and staging checklist
Base: GitHub main `6fc6890df1da8feda0fe41c9ae1d544befdf1457`.

This change does not deploy the application, contact a payment gateway, change any
production record or edit a historical migration. Apply the three new timestamped
migrations in order **in a disposable local or staging Supabase project first**.
The updated application expects them; database and application rollout must be
coordinated. Do not apply them to production solely on the strength of these tests.

## Changes

* Checkout: server-side variant pricing, same-user saved-address ownership and
  contact validation, unique variant lines, item limits, serialized equivalent
  pending-order replay, per-user order creation cap, inventory row and product
  locks, no implicit cart deletion. Shipping is calculated only from persisted
  store settings (zero when no settings row exists). The final amount is shown
  before payment if it differs from the displayed bag.
* Admin: active/non-deleted profile checks in every admin API; dedicated
  role-checked order transition RPC with row locks; restrict order writes to
  tracking fields; block fabricated payment and refund states, release unpaid
  reservations instead of incrementing stock, and require verified refund before
  cancelling paid orders. Shipped orders use the return workflow, not cancellation.
* Existing payment routes: one durable initiation claim per internal order, verify
  capture/currency/amount/order before settling, no automatic replacement of an
  existing gateway reference, no resurrection of cancelled or released-stock
  orders, idempotent settlement and refund correlation, no false processed refund
  on a pending/ambiguous response. A stuck claim or refund must be reconciled by
  an authorized operator against the provider and database rather than blindly
  issuing another attempt. No actual payment or refund was sent.
* Abuse: shared rate counter (Upstash or database; development-only in-memory),
  fail closed if production counters unavailable, trusted-edge client address
  extraction, bounded JSON/webhook/contact bodies, no-store session responses,
  generic auth errors. The provider's direct auth API still needs its own abuse
  protection and configured CAPTCHA/rate limits; those settings aren't in Git.
* Catalog RLS: active parent checks for child rows, invoker availability view,
  no public enumeration of coupons, product image bucket size/MIME limits,
  disallow future SVG store-asset uploads. Existing SVG assets are not deleted.
* Guest cart/wishlist cache: only guest content is persisted. First OAuth load
  merges guest content, and obsolete asynchronous hydration results cannot
  repopulate another user's store. Old ambiguous cache versions are intentionally
  reset once; signed-in state remains in the database.
* Atomic address/default address and variant/inventory creation; public media host
  follows HTTPS Supabase configuration. CI runs every test file, PostgreSQL
  fixture tests and dependency audit; Axios lockfile remediation.

## Behavior changes to review

1. Orders without enough live inventory are rejected, including products with
   the old allow-backorders flag. Backorders need a separately designed fulfillment
   model before re-enabling them. Server limit: 50 distinct lines, 20 units per line,
   five new orders per ten minutes per user. Equivalent pending orders are reused
   for up to 30 minutes. The browser bag currently caps ordinary lines at ten.
2. Failed or expired reservations require a new order. Late captures after release
   are recorded on a cancelled order for refund/reconciliation rather than
   resurrecting the order. An ambiguous initiation remains claimed; do not clear
   it without authoritative reconciliation. Paid orders should not be cancelled
   until their refund is verified. An already shipped order is handled via returns.
3. Old guest cache state is deliberately discarded on first version upgrade to
   avoid cross-account merging. Successful signed-in data is not deleted.
4. The production rate limiter requires at least one shared backend; otherwise
   public write endpoints temporarily fail closed. Cloudflare/Vercel must provide
   trustworthy edge headers; do not expose an origin that accepts spoofed headers.
5. The CSP still permits Next's inline scripts and styles, and existing store
   images are publicly accessible by design. A nonce/hash migration must be
   verified on dynamic, cached and Cloudflare-rendered pages before tightening.

## Reproduce locally

Use Node 24, a disposable test database and harmless placeholder public
configuration for build-only checks. No live environment values are needed.

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run test:db
npm run audit
npm run build
```

`npm run test:db` sets up in-memory PostgreSQL (PGlite) with minimal auth/storage
schema stubs, applies every migration in filename order, and runs rollback-wrapped
fixture assertions. This validates SQL syntax and behavior for duplicate/negative
quantities, foreign address, server price override, replay, inadequate stock,
unauthorized state transitions, unpaid cancellation, late payment, payment/refund
replay, and out-of-order failure. It is **not** a real Supabase Auth or Storage test,
nor a multi-connection concurrency test.

## Mandatory staging gates before launch

- Run the full migration chain against actual disposable Supabase; check grants,
  RLS and all installed policies with two ordinary users and an inactive admin.
  Run `supabase/tests/launch_hardening.sql` only in disposable staging; it rolls back
  fixtures. Historical data may require manual inventory reconciliation.
- Exercise simultaneous checkouts from two independent sessions, duplicate API
  requests, stale claims, and provider response loss using mock or test fixtures.
  Check that only genuine captured, correctly correlated events settle an order.
  Verify pending and failed refunds and webhook replay/out-of-order delivery.
- Verify auth confirmation, Google sign-in, reset, cookies, guest merge, logout,
  CAPTCHA and provider-side rate limits. Confirm a legitimately authenticated
  user can use admin CRUD only with an active admin role.
- Check actual Storage upload acceptance/rejection and permissions, contact
  delivery, browsing, search, cart, wishlist, account, checkout, and admin in
  desktop and narrow mobile browsers. Check empty/error/loading states.
- Run the normal Cloudflare build and loopback preview smoke checks separately.
  Compare production headers, SEO and performance in the intended hosting setup.

Launch verdict remains **not ready for unconditional production launch** until
these real-service gates pass. The code-level fixes and isolated SQL fixture
tests are prepared, not a substitute for staging or a live-service audit.

## Verification results from this implementation

- Next.js 16.5.2 / React 19.2.4 / TypeScript / ESLint: preserved; build and
  typecheck/lint passed.
- Full JavaScript/TypeScript regression suite: **32 passed, 0 failed**.
- Embedded PostgreSQL: **all 46 migrations** and rollback fixture assertions
  passed, including actual RLS role switching against the fixture schemas.
- npm audit including development dependencies: **0 vulnerabilities** at the
  time of checking. Used compatible patch updates, including a scoped Terser
  5.51.4 override under @node-minify/terser; did not downgrade OpenNext.
- Next production build and OpenNext Cloudflare bundle: passed with
  non-production public configuration and local fixture data.
- Generated social image asset check: passed.
- Wrangler local runtime: UNVERIFIED (executor failed before binding the local
  port with `uv_interface_addresses`). No HTTP smoke results claimed.
- Real Supabase Auth/Storage, multi-connection concurrency, real gateway events,
  responsive browser testing, production data and live deployment: UNVERIFIED.

The GitHub connector denied branch creation (HTTP 403). The delivered changed
files are a local implementation against the exact main commit, not a pushed
commit or deployment.
