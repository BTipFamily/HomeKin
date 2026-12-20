# Testing payments with the Stripe CLI (P-B)

Everything here runs in **Stripe test mode** against a **local dev server** and
a **non-production database**. The commands are in
`scripts/payments-stripe-cli-test.sh`.

## 0. Before you start

1. **A database that is not production.** `.env.local` must point at a
   Supabase project or branch that has migrations through
   `044_dispute_order.sql` applied. Production (`qbpeavkmjubtjtvjkvog`)
   is still at 039, and test payments must never land there.
2. **Stripe test keys** in `.env.local`:
   - `STRIPE_SECRET_KEY=rk_test_…` (or `sk_test_…`). The app refuses to start
     with a live key outside production.
   - `STRIPE_WEBHOOK_SECRET`: the `whsec_…` that step 1 prints.
   - `NEXT_PUBLIC_APP_URL=http://localhost:3000`.
   - Optional: `PAYMENTS_ACH_ENABLED=true` for the bank-transfer run (§9).
3. `stripe login`, using your **test** account.
4. A test member signed up for at least two paid events, so they have two
   charges.

## 1. Forward webhooks (terminal 1)

```bash
scripts/payments-stripe-cli-test.sh listen
```

Copy the printed `whsec_…` into `.env.local` as `STRIPE_WEBHOOK_SECRET`. Then
start the app in terminal 2:

```bash
npm run dev
```

## 2. Automatic checks (terminal 3)

```bash
scripts/payments-stripe-cli-test.sh checks
```

Expected:

- The webhook gives 400 with no signature and 400 with a forged one.
- `/api/webhooks/other` isn't public: it gets a 307 to `/login`.
- `/api/payments/checkout` and `/api/payments/status` refuse anonymous callers.
- Two triggered events that aren't HomeKin's each get `[200]` in terminal 1.
  The dev log says `session has no payment_id` and `dispute on a payment that
  is not ours`. They're recorded with outcome `ignored` and are never retried.

## 3. A card payment

Sign in as the test member, open the reunion, then go to **My balance**.

1. Tick one charge and press **Pay selected**. Stripe Checkout opens with one
   line per charge.
2. Pay with `4242 4242 4242 4242`, any future date, any CVC.
3. The return page shows the amount and "Confirming your payment…", then
   "Thank you — you are paid."
4. The **Your payments** list on My balance shows the payment as **Paid**.
   That charge reads Paid, and the others are still payable.
5. Terminal 1 shows `checkout.session.completed [200]`, and the receipt email
   arrives once.

Check the database:

```sql
select status, method, stripe_payment_method, amount_cents, stripe_fee_cents,
       stripe_checkout_session_id, stripe_payment_intent_id
from payments order by created_at desc limit 3;

select stripe_event_id, type, outcome, attempts, error
from webhook_events order by received_at desc limit 10;
```

The row should read `succeeded`, `stripe_card`, `card`, and have a
`stripe_fee_cents` (null only if the restricted key can't read balance
transactions).

Then check a replay, with the `evt_…` id from terminal 1:

```bash
scripts/payments-stripe-cli-test.sh resend evt_...
```

Terminal 1 shows `{"received":true,"duplicate":true}`. No second receipt
arrives and nothing changes.

## 4. Pressing Pay twice

Press **Pay all**, go back with the browser's back button, and press **Pay
all** again within a few minutes. You land on the **same** Checkout page.
`payments` gets one new row, not two.

## 5. Backing out

On Checkout, press the back arrow (Stripe's cancel link). You land on My
balance with "No payment was made". The payment is `canceled` (hidden from
the list), and the charges are payable again straight away.

## 6. A different selection while a checkout is open

1. Press **Pay selected** with one charge ticked, then leave with the
   browser's back button (not the cancel link).
2. Tick a different set that still includes that first charge, and press
   **Pay selected**.

The first payment becomes `canceled` and its session is expired at Stripe
(`scripts/payments-stripe-cli-test.sh session cs_…` reports `expired`). The
new checkout opens without a "being paid" error.

## 7. An expired checkout

Start a checkout and copy its `cs_test_…` id from the URL. Then run:

```bash
scripts/payments-stripe-cli-test.sh expire cs_test_...
```

Terminal 1 shows `checkout.session.expired [200]`. The payment is `canceled`
and the charges are payable.

## 8. A declined card, and a late webhook

**Declined card.** Pay with `4000 0000 0000 0002`. Checkout shows the decline
and lets you try another card. Our payment stays `pending`, and
`payment_intent.payment_failed` is logged and `ignored`.

**Late webhook.** Stop terminal 1 (Ctrl-C), then pay with `4242…`.

- The return page still reaches "you are paid". When it loads, it asks Stripe
  once by re-fetching the session; nothing is taken from the URL. After that,
  the 3-second poll reads only our database.
- Restart `listen`. Then resend the missed `checkout.session.completed`: it
  changes nothing.

## 9. Bank transfer (only with `PAYMENTS_ACH_ENABLED=true`)

Pay with **US bank account**, choose Stripe's **Test Institution** and the
**Success** account.

- The return page shows "Bank transfer in progress (3–5 days)", and the
  payment is `processing`. The charges show "On its way" and can't be paid
  twice.
- In test mode `checkout.session.async_payment_succeeded` follows within
  about a minute. The payment becomes `succeeded` (method `stripe_ach`), and
  the receipt is sent.
- Repeat with the **Failure** test account. The payment ends `failed`, and
  the charges are payable again.

## 10. Refunds, including ones made in the Stripe dashboard

Take the `pi_…` from the payments row in §3.

```bash
scripts/payments-stripe-cli-test.sh refund pi_... 1000
```

Partial refund: the payment becomes `partially_refunded` ("Partly refunded",
"$10.00 refunded"), and $10 of the charge is owed again.

```bash
scripts/payments-stripe-cli-test.sh refund pi_...
```

The rest of the refund: the payment becomes `refunded`.

The `refunds` table has one row per Stripe refund (`stripe_refund_id`), and
resending any of the refund events adds nothing.

## 11. Disputes

1. Pay a charge with `4000 0000 0000 0259`. It succeeds, and Stripe opens a
   dispute moments later.
2. Terminal 1 shows `charge.dispute.created [200]`. The payment is `disputed`
   ("Disputed with your bank"), and every treasurer and admin in the family
   gets the "was disputed" email, once.
3. Get the dispute's `dp_…` id:

   ```bash
   scripts/payments-stripe-cli-test.sh dispute pi_...
   ```

4. Win it:

   ```bash
   scripts/payments-stripe-cli-test.sh win dp_...
   ```

   The result is `charge.dispute.closed`, and the payment is back to
   `succeeded` (or `partially_refunded` if it had a partial refund).

For a loss, repeat steps 1–3 on another charge, then:

```bash
scripts/payments-stripe-cli-test.sh lose dp_...
```

The payment becomes `refunded`. A refund row "Dispute lost (dp_…)" covers
what was left, and the charge is owed again.

This card's dispute often reaches the app before the payment has been saved.
That is the case migration 044 covers: the payment must still end up
`disputed`, never `succeeded`, until the dispute is closed.

## 12. Rate limit

Start six **new** checkouts in ten minutes. Change the selection each time,
since pressing Pay again on the same selection reuses the checkout. The sixth
gets "Too many payment attempts. Please wait a few minutes and try again."

## 13. Card payment records are kept

Once a reunion has a card payment that went through (or is still open, partly
refunded or disputed), it can't be deleted. Neither can the member who paid,
nor that member's own account (migration 042). Open **Manage → Delete
reunion**: the dialog says why, and offers no confirm box. An admin's
**Delete** on the payer's profile says the same, and suggests merging if the
profile is a duplicate. Failed and cancelled checkouts don't count, and neither
does a payment refunded in full: refund all of them and the delete is offered
again.

To start over locally, reset the whole local database. This wipes every local
login and family as well:

```bash
npx supabase db reset
```

## Where P-B differs from the spec

These go into `docs/payments.md` in P-D.

- **Checkout expiry is 40 minutes.** Stripe's minimum `expires_at` is 30
  minutes, and the margin covers clock skew.
- **More refund events are handled.** The spec named `charge.refunded` and
  `refund.updated`. HomeKin also handles `refund.created`, `refund.failed` and
  `charge.refund.updated`, all current Stripe event names. Each one re-reads
  every refund on the intent.
- **Disputes.** `charge.dispute.closed` maps `won`, `warning_closed` and
  `prevented` to a win. Because a payment can be disputed after a partial
  refund, the state machine gained `disputed → partially_refunded`
  (migration 041).
- **Origin check.** It accepts `NEXT_PUBLIC_APP_URL`'s origin **or** the
  request's own host, so Vercel preview URLs work. A cross-site POST still
  fails, because browsers always send their own `Origin`.
- **Names.** It uses `NEXT_PUBLIC_APP_URL` (not `APP_BASE_URL`) and
  `/reunion/[id]/…` paths (not `/reunions/…`), as agreed.
- **Wallets.** `payment_method_types: ['card']` still offers Apple Pay and
  Google Pay. It drops Cash App Pay and Link, which the old checkout offered
  through dynamic payment methods.
