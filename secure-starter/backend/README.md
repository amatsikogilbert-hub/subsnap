# SubSnap secure backend starter

This is a **new, separate backend starter**. It does not modify `output/subsnap`. It is not deployed and does not make the existing public frontend secure by itself. The frontend must be changed to use Supabase Auth, `get_access_status()`, and `user_state`; do not ship a client-side access flag as the authority.

## What it implements

- **Supabase Auth account trial:** a database trigger records a new account's trial end as the database's `clock_timestamp() + 24 hours`. Existing accounts are backfilled from their original `auth.users.created_at + 24 hours`, so applying the migration cannot restart old trials.
- **Provisional subscription definition (must be confirmed before launch):** the current starter models UGX 20,000 as exactly **30 consecutive days** from verified payment completion (or extends from an already later paid expiry). This is a fixed 30-day period, not a calendar month. That is an unapproved implementation assumption for the requested “monthly” plan; confirm the billing term with Gilbert before offering checkout. There is **no auto-renewal**; a customer must manually start another checkout.
- **Authoritative entitlement:** `public.get_access_status()` returns JSONB with `active`, `trial_ends_at`, and `paid_until`. It requires an authenticated session and cannot be called as `anon`.
- **One-row user data:** `public.user_state(user_id uuid primary key, state jsonb)` stores the full per-user JSON document in one row. RLS only allows that user to read/write/delete their row while trial or paid access is active. RLS—not the client—blocks expired access.
- **Pesapal API 3.0:** authenticated `create-checkout` fixes the amount, currency, description, callback URL and IPN ID server-side. The Edge Function verifies the Supabase JWT and email before creating an order. It never accepts a price or user ID from the browser. Checkout replays with the same user/idempotency UUID reuse the persisted merchant reference. A transport timeout or malformed response leaves the order `initiating`; retry with that **same** UUID, never a new one. Pesapal documents that submitting a previously used `id` returns the existing order and tracking ID, so recovery does not create another Pesapal order. Concurrent submits with that same reference are safe under that provider contract; SQL also serializes identical attachments and only permits one unresolved checkout per user (different keys get a conflict).
- **Verified IPN:** `pesapal-ipn` accepts Pesapal's GET notification, matches its tracking ID and merchant reference against a previously recorded order, then calls Pesapal's Get Transaction Status API from the server. Only a matching status-code `1`, amount `20000`, and currency `UGX` can grant paid time. Duplicate notifications do not grant twice. Failed, pending, mismatched, or unknown orders grant nothing. If an IPN races ahead of saving the returned tracking ID, the lookup fails and the handler replies HTTP 500, **not processed**; Pesapal may retry, and the user can also retry checkout with the same idempotency UUID to recover/save the provider order. A later reversed payment is marked reversed and paid expiries are recalculated from remaining completed orders.
- **Serialized entitlement ledger:** after locking the matched order, payment-status processing locks that account's `account_access` row before changing order state or recomputing `paid_until`. This serializes two distinct simultaneous payments/reversals for one user so each recomputation sees earlier committed ledger changes.
- **Private payment records:** payment orders and entitlement timestamps are in the non-API `private` schema. The `private` schema must remain absent from Supabase's exposed API schemas. Public payment RPC entry points are explicitly executable only by `service_role`; keep that key server-only.

## Setup

1. Create a Supabase project and enable the sign-in methods the app will use. If using email/password, enable email confirmation. This starter rejects checkout without `email_confirmed_at`.
2. From this `backend` directory, link the **new** Supabase project and apply the migration:

   ```sh
   supabase login
   supabase link --project-ref YOUR_NEW_PROJECT_REF
   supabase db push
   ```

   Verify that the Data API exposes `public` as usual but does **not** expose `private`. Do not run this migration against the existing `output/subsnap` project unless you intentionally choose and audit that project separately.
3. In Pesapal, start with the sandbox merchant credentials for Uganda. Deploy `pesapal-ipn` first so its public URL exists:

   ```sh
   supabase functions deploy pesapal-ipn --no-verify-jwt
   ```

   Register `https://YOUR_PROJECT_REF.supabase.co/functions/v1/pesapal-ipn` once through Pesapal API 3.0 `POST /api/URLSetup/RegisterIPN` using `ipn_notification_type: "GET"`. Save the returned `ipn_id`; the order API needs it as `notification_id`. Pesapal does not sign these IPNs, so this endpoint treats them only as hints and verifies every transaction via the authenticated status API.
4. Set function secrets (substitute your own values; never commit them):

   ```sh
   supabase secrets set \
     PESAPAL_ENV=sandbox \
     PESAPAL_CONSUMER_KEY='YOUR_SANDBOX_KEY' \
     PESAPAL_CONSUMER_SECRET='YOUR_SANDBOX_SECRET' \
     PESAPAL_NOTIFICATION_ID='RETURNED_IPN_UUID' \
     SUBSNAP_APP_ORIGIN='https://YOUR_APP_HOST' \
     SUBSNAP_CALLBACK_URL='https://YOUR_APP_HOST/payment/return'
   ```

   Supabase Edge Functions also need `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`. The hosted runtime normally injects project values; if a value is not present in your runtime, configure it as a server secret. **Never expose the service-role key or Pesapal secret in the frontend.**
5. Deploy checkout and its authenticated, user-scoped recovery endpoint with JWT verification enabled:

   ```sh
   supabase functions deploy create-checkout
   supabase functions deploy recover-checkout
   ```

6. Before offering checkout, confirm whether “monthly” means 30 days or a calendar month; the migration currently uses 30 days only as a **provisional, unapproved assumption**. Then test the full flow in the Pesapal sandbox before switching to live. Confirm the status response really reports `amount: 20000`, `currency: "UGX"`, `status_code: 1` for the Uganda merchant. Use a live-only Pesapal credential and live IPN registration before production. Do not enable live checkout until both the billing term and the merchant account's UGX settlement/currency are confirmed.

### One-time Pesapal IPN registration API call

Use the official API 3.0 Authentication endpoint to obtain a short-lived bearer token, then call the URL setup endpoint. For example, in a private shell with credentials supplied as environment variables (do not paste real secrets into source control):

```sh
curl -sS https://cybqa.pesapal.com/pesapalv3/api/Auth/RequestToken \
  -H 'Accept: application/json' -H 'Content-Type: application/json' \
  -d '{"consumer_key":"'"$PESAPAL_CONSUMER_KEY"'","consumer_secret":"'"$PESAPAL_CONSUMER_SECRET"'"}'

# Put the returned token in PESAPAL_TOKEN, then register the deployed URL:
curl -sS https://cybqa.pesapal.com/pesapalv3/api/URLSetup/RegisterIPN \
  -H "Authorization: Bearer $PESAPAL_TOKEN" \
  -H 'Accept: application/json' -H 'Content-Type: application/json' \
  -d '{"url":"https://YOUR_PROJECT_REF.supabase.co/functions/v1/pesapal-ipn","ipn_notification_type":"GET"}'
```

Copy the returned `ipn_id` into `PESAPAL_NOTIFICATION_ID`. Repeat registration against the live base URL for production; sandbox and live use different credentials and IPN IDs.

## Frontend contract

- Sign the user in with Supabase Auth. Get `user.id` from the verified session, not a user-entered ID.
- Check access via `supabase.rpc('get_access_status')`. The response is an object like `{ "active": true, "trial_ends_at": "...", "paid_until": null }`. This is useful for display; RLS remains the enforcement point.
- Keep all user data in one `user_state` row. Example:

  ```ts
  const { data: { user } } = await supabase.auth.getUser();
  const { error } = await supabase.from('user_state').upsert({
    user_id: user!.id,
    state: completeAppState,
  });
  ```

  The database rejects access to another user's row and rejects all state reads/writes after both entitlements expire. Upsert the complete JSON state document, not fragments in separate rows.
- For payment, persist a user-scoped UUID on the client, then POST `{ "idempotency_key": "<saved UUID>" }` with the user's Supabase bearer token to `/functions/v1/recover-checkout` before creating an order. Recovery returns only the authenticated user's exact key status: `not_found`/`initiating` may continue using that same key, `pending` reuses the stored redirect, and only an explicitly verified terminal `failed` result lets the UI clear the key for a later user-initiated checkout. `review`, `completed` without active entitlement, malformed status, and network errors fail closed and retain the key. Then POST the same key to `/functions/v1/create-checkout`; after a conflict, recover again rather than rotate the key. The server submits the same stored Pesapal merchant reference. A different key while an order is unresolved returns conflict. The checkout response's `amount`, `currency`, and `access_period_days` are informational, not client-controlled. `access_period_days: 30` is the starter's provisional, unapproved interpretation of monthly access—confirm the term before enabling sales.
- A browser redirect/callback is **not proof of payment**. After returning, poll `get_access_status()` and show pending until the IPN verification updates the database. Never unlock from callback parameters or frontend state.

## Local regression checks

Run the source-level recovery checks from this directory:

```sh
python3 -m unittest discover -s tests -v
```

These check same-key retry identity, ambiguous submit handling, duplicate result attachment, early-IPN rejection, per-account row locking order, and the provisional billing term. They are static regression checks, not TypeScript compilation or live SQL/Pesapal integration tests.

## Fail-closed boundaries and known setup work

- No Supabase project, credentials, Pesapal merchant keys, sandbox payment, or deployment was available for this starter. The SQL and functions are un-applied/un-deployed here; run the sandbox integration tests before using it.
- Payment status validation depends on Pesapal API 3.0's server response, including exact tracking ID, merchant reference, amount, currency and status. An unavailable API, malformed response, database error, or amount/currency mismatch leaves access ungranted (mismatches are left in `review`). If a successful Pesapal submit response is lost before its tracking ID is stored, the row remains `initiating`; retry with the same idempotency UUID to submit the same merchant reference and recover Pesapal's existing tracking ID. If the provider cannot be reached repeatedly, the order remains unresolved and blocks new keys; reconcile with Pesapal/support rather than guessing or making a new order.
- IPNs are not cryptographically authenticated by Pesapal. The handler only accepts a pre-existing order and re-checks status using server credentials, preventing the notification itself from granting entitlement. Apply Edge Function rate limits/monitoring before a public launch.
- This is one-time checkout only: no recurring billing, saved payment method, auto-renewal, cancellation UI, refunds, or admin refund workflow. Reversal notifications remove their grant from the ledger, but support/finance handling for refunds is still a human operational process.
- Configure a real HTTPS app origin/callback URL, validate live account currency and notification setup, and run authorization/RLS and replay tests before production. Do not present this starter as deployed or production-audited.

## Official references checked

- Supabase Edge Function auth and secrets: <https://supabase.com/docs/guides/functions/auth> and <https://supabase.com/docs/guides/functions/secrets>
- Supabase database functions and RLS: <https://supabase.com/docs/guides/database/functions> and <https://supabase.com/docs/guides/database/postgres/row-level-security>
- Pesapal API 3.0 authentication: <https://developer.pesapal.com/api/authentication/>
- Pesapal register IPN: <https://developer.pesapal.com/api/register-ipn/>
- Pesapal submit order: <https://developer.pesapal.com/api/submit-order/>
- Pesapal IPN handling: <https://developer.pesapal.com/guides/ipn/>
- Pesapal transaction status (the authoritative payment result): <https://developer.pesapal.com/api/transaction-status/>
- Pesapal repeated order IDs return the existing order and same tracking ID: <https://developer.pesapal.com/api/submit-order/> and <https://developer.pesapal.com/api/errors/>
- PostgreSQL row-level `FOR UPDATE` locking and transaction serialization: <https://www.postgresql.org/docs/current/explicit-locking.html>
