-- Card payment records are kept.
--
-- A payment made through Stripe describes money Stripe took and still holds a
-- record of. Until now deleting a reunion, a member, your own account or a whole
-- family cascaded into `payments` and erased those rows (the audit log kept a
-- trail), leaving the nightly reconciliation to report Stripe charges with no
-- payment behind them, for good.
--
-- From here a card or bank payment can only go away once no money is left in
-- it: failed, canceled, or refunded in full. Every other status (pending,
-- processing, succeeded, partially_refunded, disputed) is kept. A full refund
-- lets go so that somebody who got all their money back can still delete their
-- account. Stripe keeps its own record, the audit log keeps ours, and the
-- reconciliation ignores a charge that nets to zero.
--
-- One row trigger on `payments` covers every path, because ON DELETE CASCADE
-- fires the child table's row triggers: delete_reunion, delete_member,
-- delete_my_account, a family delete, or a direct delete. The raise aborts the
-- whole statement, so nothing else is half-deleted. merge_members moves a
-- duplicate's payments to the kept profile before deleting it, so merging still
-- works.
--
-- Manual payments (cash, check, Zelle, Cash App, other) are unchanged: they
-- have no counterpart at Stripe.
--
-- The app checks the same rule before offering a delete (see
-- src/lib/payments/kept-records.ts) so the button can be disabled with the
-- reason; this trigger is the guarantee.

create or replace function payments_keep_card_records()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.method in ('stripe_card', 'stripe_ach')
     and old.status not in ('failed', 'canceled', 'refunded') then
    raise exception 'This includes card payments made through Stripe, and HomeKin keeps those records. Only failed, cancelled or fully refunded card payments can be removed.'
      using errcode = 'restrict_violation',
            hint = 'A checkout that is still open expires within 40 minutes.';
  end if;
  return old;
end $$;

create trigger payments_keep_card_records
  before delete on payments
  for each row execute function payments_keep_card_records();
