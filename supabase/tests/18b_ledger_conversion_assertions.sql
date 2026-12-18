\set ON_ERROR_STOP on

-- After migration 040 has converted 18a's old-ledger rows.

create or replace function assert(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %', label; end if;
end $$;

do $$
declare
  v_payer constant uuid := '18100000-0000-0000-0000-000000000002';
  c record;
begin
  perform assert('the old tables are gone',
    to_regclass('public.balances') is null and to_regclass('public.payments_legacy') is null
    and to_regclass('public.balances_legacy') is null);

  -- B1: two payments, both kept with their ids, now one charge of 2 x $50.
  select * into c from charge_balances where charge_id = '18500000-0000-0000-0000-000000000001';
  perform assert('a balance keeps its id as a charge', c.charge_id is not null);
  perform assert('a $100 balance for 2 becomes 2 x $50', c.quantity = 2 and c.unit_amount_cents = 5000);
  perform assert('the charge links its signup', c.signup_id = '18400000-0000-0000-0000-000000000001');
  perform assert('both payments count as paid', c.paid_cents = 10000 and c.payable_cents = 0);
  perform assert('a card payment converts to stripe_card, keeping its wallet',
    (select method = 'stripe_card' and stripe_payment_method = 'apple_pay' and stripe_checkout_session_id = 'cs_test_b1'
     from payments where id = '18600000-0000-0000-0000-000000000002'));
  perform assert('an admin-recorded Zelle payment is confirmed by that admin',
    (select status = 'succeeded' and confirmed_by = '18100000-0000-0000-0000-000000000001'
     from payments where id = '18600000-0000-0000-0000-000000000001'));
  perform assert('a Stripe payment has no confirmer',
    (select confirmed_by is null from payments where id = '18600000-0000-0000-0000-000000000002'));

  -- B2: the refund row becomes a refund of the payment it belongs to.
  select * into c from charge_balances where charge_id = '18500000-0000-0000-0000-000000000002';
  perform assert('the refunded balance has $50 paid, $25 still payable',
    c.paid_cents = 5000 and c.payable_cents = 2500);
  perform assert('a bank-debit payment converts to stripe_ach and partially_refunded',
    (select method = 'stripe_ach' and status = 'partially_refunded'
     from payments where id = '18600000-0000-0000-0000-000000000003'));
  perform assert('the refund keeps its Stripe id and lands on the right payment',
    (select count(*) = 1 from refunds where payment_id = '18600000-0000-0000-0000-000000000003'
       and stripe_refund_id = 're_test_b2' and amount_cents = 2500 and status = 'succeeded'));
  perform assert('the refund is a negative allocation',
    (select sum(amount_cents) = -2500 from payment_allocations where refund_id is not null));
  perform assert('a refund row is not converted into a payment',
    not exists (select 1 from payments where id = '18600000-0000-0000-0000-000000000004'));

  -- B3: cancelled but paid.
  select * into c from charge_balances where charge_id = '18500000-0000-0000-0000-000000000003';
  perform assert('a $0 balance with money on it becomes a void charge', c.status = 'void');
  perform assert('and its money shows as a credit', c.credit_cents = 3000 and c.payable_cents = 0);

  -- B4: pending manual payment.
  perform assert('a general fund balance becomes a general_fund charge',
    (select kind = 'general_fund' from charges where id = '18500000-0000-0000-0000-000000000004'));
  perform assert('an unconfirmed payment waits for confirmation and reserves the charge',
    (select status = 'pending_confirmation' from payments where id = '18600000-0000-0000-0000-000000000006')
    and (select reserved_cents = 2000 and payable_cents = 0 from charge_balances
         where charge_id = '18500000-0000-0000-0000-000000000004'));
  perform assert('a self-reported payment has its payer as creator',
    (select created_by = v_payer from payments where id = '18600000-0000-0000-0000-000000000006'));

  -- B5, B6.
  perform assert('a balance with nothing owed or paid is dropped',
    not exists (select 1 from charges where id = '18500000-0000-0000-0000-000000000005'));
  perform assert('an amount that does not split evenly stays one line',
    (select quantity = 1 and unit_amount_cents = 3334 from charges where id = '18500000-0000-0000-0000-000000000006'));

  perform assert('the totals match the old ledger',
    (select owed_cents = 10000 + 7500 + 2000 + 3334 and paid_cents = 10000 + 5000 + 3000 and reserved_cents = 2000
     from member_reunion_balances where payer_member_id = v_payer));

  perform assert('every money row is in the family',
    not exists (select 1 from charges where family_id is null)
    and not exists (select 1 from payments where family_id is null));

  perform assert('the receipt still points at its payment',
    (select payment_id = '18600000-0000-0000-0000-000000000002' from email_sends where kind = 'payment_receipt'));
  perform assert('and the receipt now references the new payments table',
    exists (select 1 from pg_constraint where conname = 'email_sends_payment_id_fkey'
            and confrelid = 'public.payments'::regclass));

  perform assert('the conversion was audited only by the refund it settled',
    (select count(*) from payment_audit_log where action = 'refund_status') = 1);
end $$;

-- From here on signups drive charges.
do $$
begin
  insert into signups (id, sub_event_id, member_id, headcount) values
    ('18400000-0000-0000-0000-000000000003', '18300000-0000-0000-0000-000000000003', '18100000-0000-0000-0000-000000000002', 2);
  perform assert('a new signup gets a charge at today''s price',
    (select amount_cents = 6000 and status = 'active' from charges
     where signup_id = '18400000-0000-0000-0000-000000000003'));
end $$;
