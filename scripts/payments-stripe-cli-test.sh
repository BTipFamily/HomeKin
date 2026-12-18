#!/usr/bin/env bash
# Exercises HomeKin's Stripe payments (P-B) against a local dev server with the
# Stripe CLI, in TEST MODE only. The walkthrough, with what to expect at each
# step, is docs/payments-testing.md.
#
#   scripts/payments-stripe-cli-test.sh listen                # terminal 1: forward webhooks
#   scripts/payments-stripe-cli-test.sh checks                # automatic checks
#   scripts/payments-stripe-cli-test.sh session cs_test_...   # where a checkout stands at Stripe
#   scripts/payments-stripe-cli-test.sh expire cs_test_...    # expire an open checkout
#   scripts/payments-stripe-cli-test.sh refund pi_... [cents] # refund all or part
#   scripts/payments-stripe-cli-test.sh dispute pi_...        # show the dispute on a payment
#   scripts/payments-stripe-cli-test.sh win dp_...            # close a test dispute as won
#   scripts/payments-stripe-cli-test.sh lose dp_...           # close a test dispute as lost
#   scripts/payments-stripe-cli-test.sh resend evt_...        # deliver an event a second time
#
# Needs: `stripe login` against your test account, `npm run dev` on APP_URL,
# and STRIPE_WEBHOOK_SECRET in .env.local set to the secret `listen` prints.
# The Stripe CLI works in test mode unless given --live, which this script
# never passes.
set -euo pipefail

APP_URL=${APP_URL:-http://localhost:3000}
HOOK="$APP_URL/api/webhooks/stripe"
EVENTS=checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,charge.refunded,refund.created,refund.updated,refund.failed,charge.refund.updated,charge.dispute.created,charge.dispute.closed,payment_intent.payment_failed

die() { echo "error: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is not installed"; }
need stripe
need jq

case "$APP_URL" in
  http://localhost:*|http://127.0.0.1:*) ;;
  *) die "APP_URL must be a local dev server, got $APP_URL" ;;
esac

# Talk to the same Stripe account (or sandbox) as the app: the CLI's own login
# can be a different one, and then events never reach the app. The Stripe CLI
# reads STRIPE_API_KEY from the environment, which keeps the key out of `ps`.
# Test keys only.
if [ -z "${STRIPE_API_KEY:-}" ]; then
  env_file="$(cd "$(dirname "$0")/.." && pwd)/.env.local"
  if [ -f "$env_file" ]; then
    STRIPE_API_KEY=$(sed -n 's/^STRIPE_SECRET_KEY=//p' "$env_file" | head -1 | tr -d "\"' ")
  fi
fi
case "${STRIPE_API_KEY:-}" in
  sk_test_*|rk_test_*) export STRIPE_API_KEY ;;
  '') echo "note: no STRIPE_SECRET_KEY in .env.local; using the Stripe CLI's own login" >&2 ;;
  *) die "STRIPE_SECRET_KEY in .env.local must be a test key (sk_test_ or rk_test_)" ;;
esac

# POST {} to a URL, optionally with one extra header; prints the HTTP status.
status_of() {
  local url=$1 header=${2:-x-test: 1}
  curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
    -H "$header" --data '{}' "$url"
}

FAILED=0
expect() { # label want got
  if [ "$2" = "$3" ]; then echo "PASS  $1 ($3)"; else echo "FAIL  $1 (wanted $2, got $3)"; FAILED=1; fi
}

cmd=${1:-help}
shift || true

case "$cmd" in
  listen)
    echo "Forwarding to $HOOK. Put the whsec_ secret printed below in .env.local as"
    echo "STRIPE_WEBHOOK_SECRET, and restart 'npm run dev' if it changed."
    # --latest: events in the current API format. Without it the CLI uses the account's
    # default version, which can be years old and leave out fields such as payment_intent.
    exec stripe listen --latest --events "$EVENTS" --forward-to "$HOOK"
    ;;

  checks)
    need curl
    echo "--- the webhook is public, but only Stripe's signature gets in"
    expect "no signature is refused" 400 "$(status_of "$HOOK")"
    expect "a forged signature is refused" 400 "$(status_of "$HOOK" 'stripe-signature: t=1,v1=deadbeef')"

    echo "--- nothing else under /api/webhooks is public"
    got=$(status_of "$APP_URL/api/webhooks/other")
    case "$got" in
      302|307|401|404) echo "PASS  /api/webhooks/other is not open ($got)" ;;
      *) echo "FAIL  /api/webhooks/other answered $got"; FAILED=1 ;;
    esac

    echo "--- checkout and the status poll need a login and our own origin"
    got=$(status_of "$APP_URL/api/payments/checkout" "origin: $APP_URL")
    case "$got" in
      302|307|401) echo "PASS  checkout without a login is refused ($got)" ;;
      *) echo "FAIL  checkout without a login answered $got"; FAILED=1 ;;
    esac
    got=$(status_of "$APP_URL/api/payments/checkout" 'origin: https://evil.example')
    case "$got" in
      302|307|403) echo "PASS  checkout from another site is refused ($got)" ;;
      *) echo "FAIL  checkout from another site answered $got"; FAILED=1 ;;
    esac
    got=$(curl -s -o /dev/null -w '%{http_code}' "$APP_URL/api/payments/status?session_id=cs_test_x")
    case "$got" in
      302|307|401) echo "PASS  the status poll without a login is refused ($got)" ;;
      *) echo "FAIL  the status poll answered $got"; FAILED=1 ;;
    esac

    echo "--- events that are not HomeKin's are recorded as ignored, never retried"
    echo "    (watch the listen terminal: each should get [200])"
    stripe trigger checkout.session.completed >/dev/null
    echo "    triggered checkout.session.completed: dev log '[Payments] session has no payment_id'"
    stripe trigger charge.dispute.created >/dev/null
    echo "    triggered charge.dispute.created: dev log '[Payments] dispute on a payment that is not ours'"

    echo
    if [ "$FAILED" = 0 ]; then
      echo "All automatic checks passed."
      echo "Next: the card, decline, cancel, refund and dispute runs in docs/payments-testing.md."
    else
      echo "Some checks FAILED."
      exit 1
    fi
    ;;

  session)
    [ $# -ge 1 ] || die "usage: session cs_test_..."
    stripe get "/v1/checkout/sessions/$1" -d "expand[]=payment_intent" \
      | jq '{id, status, payment_status, expires_at, client_reference_id, metadata,
             payment_intent: .payment_intent.id, intent_status: .payment_intent.status}'
    ;;

  expire)
    [ $# -ge 1 ] || die "usage: expire cs_test_..."
    stripe post "/v1/checkout/sessions/$1/expire" | jq '{id, status}'
    ;;

  refund)
    [ $# -ge 1 ] || die "usage: refund pi_... [amount_cents]"
    if [ $# -ge 2 ]; then
      stripe post /v1/refunds -d "payment_intent=$1" -d "amount=$2" | jq '{id, amount, status}'
    else
      stripe post /v1/refunds -d "payment_intent=$1" | jq '{id, amount, status}'
    fi
    ;;

  dispute)
    [ $# -ge 1 ] || die "usage: dispute pi_..."
    stripe get /v1/disputes -d "payment_intent=$1" | jq '.data[] | {id, status, amount, reason}'
    ;;

  win|lose)
    [ $# -ge 1 ] || die "usage: $cmd dp_..."
    # In test mode Stripe decides a dispute from this evidence text.
    if [ "$cmd" = win ]; then evidence=winning_evidence; else evidence=losing_evidence; fi
    stripe post "/v1/disputes/$1" -d "evidence[uncategorized_text]=$evidence" | jq '{id, status}'
    echo "Stripe closes it within a few seconds; charge.dispute.closed follows."
    ;;

  resend)
    [ $# -ge 1 ] || die "usage: resend evt_..."
    stripe events resend "$1"
    echo "Expect {\"received\":true,\"duplicate\":true} in the listen terminal, and no second receipt."
    ;;

  *)
    sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'
    ;;
esac
