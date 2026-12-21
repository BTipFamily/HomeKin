#!/usr/bin/env bash
# Applies every migration to a throwaway Postgres cluster and exercises
# merge_members against it. The function reassigns rows across fourteen tables
# with several unique constraints in play, which is not something you want to
# discover is wrong in production.
#
#   supabase/tests/run.sh
#
# Needs a local postgres: apt install postgresql-16, or on macOS brew install postgresql@16. Nothing here touches your
# Supabase project.
set -euo pipefail

# Debian/Ubuntu path by default; on macOS, Homebrew's keg-only postgresql@16.
if [ -z "${PGBIN:-}" ] && [ ! -x /usr/lib/postgresql/16/bin/initdb ] && command -v brew >/dev/null 2>&1; then
  PGBIN="$(brew --prefix postgresql@16 2>/dev/null)/bin"
  # macOS postgres refuses to start ("postmaster became multithreaded") without one.
  export LC_ALL=${LC_ALL:-en_US.UTF-8}
fi
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}
# createdb, dropdb and psql are called bare below.
export PATH="$PGBIN:$PATH"
PGDATA=${PGDATA:-/var/tmp/homekin-pgtest}
PGPORT=${PGPORT:-5488}
PGSOCK=${PGSOCK:-/var/tmp}
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

export PGHOST="$PGSOCK" PGPORT PGUSER=postgres

cleanup() {
  if [ "$(id -u)" = "0" ]; then
    su postgres -c "$PGBIN/pg_ctl -D $PGDATA stop -m immediate" >/dev/null 2>&1 || true
  else
    "$PGBIN/pg_ctl" -D "$PGDATA" stop -m immediate >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

# The server refuses to run as root, so in a root container (CI, devcontainers)
# everything server-side is done as the postgres system user. The psql client
# is happy either way.
if [ "$(id -u)" = "0" ]; then
  id postgres >/dev/null 2>&1 || useradd -m postgres
  as_pg() { su postgres -c "$*"; }
  mkdir -p "$PGDATA"; chown postgres "$PGDATA"; chmod 700 "$PGDATA"
else
  as_pg() { eval "$*"; }
fi

if [ ! -f "$PGDATA/PG_VERSION" ]; then
  as_pg "$PGBIN/initdb -D $PGDATA -A trust -U postgres" >/dev/null
fi

as_pg "$PGBIN/pg_ctl -D $PGDATA -o '-p $PGPORT -k $PGSOCK' -l $PGDATA/server.log start" >/dev/null
sleep 1

dropdb --if-exists homekin_test >/dev/null 2>&1 || true
createdb homekin_test

# Card payments are kept (migration 042): deleting a member or reunion that has
# one is refused. Test fixtures start by clearing the previous file's rows, so
# leftover payments are cleared first, with that one trigger off for the moment
# it takes. It is back on before the next file runs.
clear_kept_payments() {
  psql -q -d homekin_test -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
alter table payments disable trigger payments_keep_card_records;
delete from payments;
alter table payments enable trigger payments_keep_card_records;
SQL
}

echo "--- applying schema"
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/00_supabase_shim.sql"
for f in "$ROOT"/supabase/migrations/*.sql; do
  psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$f"
  echo "    $(basename "$f")"
done

echo "--- merge_members: full merge"
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/01_merge_members_fixture.sql" >/dev/null
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/02_merge_members_assertions.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- merge_members: guard rails"
dropdb --if-exists homekin_test >/dev/null 2>&1
createdb homekin_test
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/00_supabase_shim.sql"
for f in "$ROOT"/supabase/migrations/*.sql; do
  psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$f"
done
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/03_merge_members_guards.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- email normalization backfill"
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/04_email_normalization.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- delete_member"
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/05_delete_member.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- delete_reunion"
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/06_delete_reunion.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- payments ledger"
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/07_payments_ledger.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- unread counts"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/08_unread_counts.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- event deadlines"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/09_event_deadlines.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- photo comments and likes"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/10_photo_social.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- merge keeps payment history"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/11_merge_payments.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- households and attendees"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/12_households_attendees.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- interest responses"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/13_interest.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- event booking modes and price tiers"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/14_event_modes.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- support needs and interest dates"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/15_support_needs.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- webhook idempotency and refunds"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/16_webhook_events.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- family isolation"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/17_family_isolation.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- payments RLS (who can see and move money)"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/19_payments_rls.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- checkout sessions and disputes (041)"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/20_payments_checkout.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- card payment records are kept (042)"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/21_keep_card_payments.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- roles and logins cannot be changed through the API (043)"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/22_protect_member_roles.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- disputes in any order (044)"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/23_dispute_order.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- event ideas and voting (045)"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/24_event_ideas.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- agenda drafts and sharing (047)"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/25_agenda_drafts.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- the daily limit on AI agenda drafts (048)"
clear_kept_payments
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/26_agenda_ai_limit.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'

echo "--- ledger conversion (old balances and payments into 040's ledger)"
dropdb --if-exists homekin_test >/dev/null 2>&1
createdb homekin_test
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/00_supabase_shim.sql"
for f in "$ROOT"/supabase/migrations/*.sql; do
  [[ "$(basename "$f")" < "040" ]] || break
  psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$f"
done
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/18a_ledger_conversion_fixture.sql" >/dev/null
for f in "$ROOT"/supabase/migrations/*.sql; do
  [[ "$(basename "$f")" < "040" ]] && continue
  psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$f" >/dev/null 2>&1 \
    || { echo "    $(basename "$f") failed on legacy data:"; psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$f" 2>&1 | tail -5; exit 1; }
done
psql -q -d homekin_test -v ON_ERROR_STOP=1 -f "$ROOT/supabase/tests/18b_ledger_conversion_assertions.sql" 2>&1 \
  | sed 's/^psql.*NOTICE:  /    /'
