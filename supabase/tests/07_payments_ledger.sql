\set ON_ERROR_STOP on

-- The payments ledger (040): charges, payments, allocations, refunds, audit.
--
-- Runs as the superuser, the way the service-role client calls these functions.
-- What members may read and write directly is 19_payments_rls.sql.

create or replace function assert(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %', label; end if;
end $$;

-- Runs p_sql and passes if it raises p_state (an SQLSTATE).
create or replace function assert_raises(label text, p_sql text, p_state text) returns void language plpgsql as $$
declare v_state text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state = p_state then
      raise notice 'PASS  %', label;
      return;
    end if;
    raise exception 'FAIL  % (raised % instead of %: %)', label, v_state, p_state, sqlerrm;
  end;
  raise exception 'FAIL  % (did not raise)', label;
end $$;

delete from members;
delete from auth.users;
delete from reunions;

insert into members (id, name, email, role) values
  ('07100000-0000-0000-0000-000000000001', 'Tess Treasurer', 't@x.com', 'treasurer'),
  ('07100000-0000-0000-0000-000000000002', 'Cal Committee', 'c@x.com', 'committee'),
  ('07100000-0000-0000-0000-000000000003', 'Mia Member', 'm@x.com', 'member'),
  ('07100000-0000-0000-0000-000000000004', 'Ned Member', 'n@x.com', 'member'),
  ('07100000-0000-0000-0000-000000000005', 'Ada Admin', 'a@x.com', 'admin');

insert into reunions (id, name, year) values ('07200000-0000-0000-0000-000000000001', 'R', 2026);
insert into sub_events (id, reunion_id, name, date, cost_per_person) values
  ('07300000-0000-0000-0000-000000000001', '07200000-0000-0000-0000-000000000001', 'Banquet', '2026-08-01', 50),
  ('07300000-0000-0000-0000-000000000002', '07200000-0000-0000-0000-000000000001', 'Picnic', '2026-08-02', 20),
  ('07300000-0000-0000-0000-000000000003', '07200000-0000-0000-0000-000000000001', 'Tea', '2026-08-03', 0.25);

-- Mia: banquet x2 ($100), picnic x1 ($20), tea x1 ($0.25). Ned: banquet x1.
insert into signups (id, sub_event_id, member_id, headcount) values
  ('07400000-0000-0000-0000-000000000001', '07300000-0000-0000-0000-000000000001', '07100000-0000-0000-0000-000000000003', 2),
  ('07400000-0000-0000-0000-000000000002', '07300000-0000-0000-0000-000000000002', '07100000-0000-0000-0000-000000000003', 1),
  ('07400000-0000-0000-0000-000000000003', '07300000-0000-0000-0000-000000000003', '07100000-0000-0000-0000-000000000003', 1),
  ('07400000-0000-0000-0000-000000000004', '07300000-0000-0000-0000-000000000001', '07100000-0000-0000-0000-000000000004', 1);

create temp table ids (k text primary key, v uuid);
insert into ids select 'banquet', id from charges where signup_id = '07400000-0000-0000-0000-000000000001';
insert into ids select 'picnic', id from charges where signup_id = '07400000-0000-0000-0000-000000000002';
insert into ids select 'tea', id from charges where signup_id = '07400000-0000-0000-0000-000000000003';
insert into ids select 'ned', id from charges where signup_id = '07400000-0000-0000-0000-000000000004';
create or replace function id(p text) returns uuid language sql as $$ select v from ids where k = p $$;

-- ============================================================
-- signups make charges
-- ============================================================
do $$
begin
  perform assert('a signup makes a charge at the event price',
    (select quantity = 2 and unit_amount_cents = 5000 and amount_cents = 10000 and kind = 'event'
     from charges where id = id('banquet')));
  perform assert('the member owes the total of their charges',
    (select owed_cents = 12025 and payable_cents = 12025 from member_reunion_balances
     where payer_member_id = '07100000-0000-0000-0000-000000000003'));
  perform assert('creating a charge is audited',
    (select count(*) from payment_audit_log where action = 'charge_created') = 4);
end $$;

-- ============================================================
-- Stripe checkout
-- ============================================================
do $$
declare
  r jsonb;
  r2 jsonb;
  v_payment uuid;
begin
  perform assert_raises('a checkout under $0.50 is refused',
    format('select create_stripe_payment(%L, %L, array[%L]::uuid[], 200000)',
      '07100000-0000-0000-0000-000000000003', '07200000-0000-0000-0000-000000000001', id('tea')),
    '23514');
  perform assert_raises('a checkout over the cap is refused',
    format('select create_stripe_payment(%L, %L, array[%L]::uuid[], 5000)',
      '07100000-0000-0000-0000-000000000003', '07200000-0000-0000-0000-000000000001', id('banquet')),
    '23514');
  perform assert_raises('nobody can pay someone else''s charge',
    format('select create_stripe_payment(%L, %L, array[%L]::uuid[], 200000)',
      '07100000-0000-0000-0000-000000000003', '07200000-0000-0000-0000-000000000001', id('ned')),
    '42501');
  perform assert_raises('an unknown charge is refused',
    format('select create_stripe_payment(%L, %L, array[%L]::uuid[], 200000)',
      '07100000-0000-0000-0000-000000000003', '07200000-0000-0000-0000-000000000001', gen_random_uuid()),
    'P0002');

  r := create_stripe_payment('07100000-0000-0000-0000-000000000003', '07200000-0000-0000-0000-000000000001',
                             array[id('banquet'), id('picnic')], 200000);
  v_payment := (r ->> 'payment_id')::uuid;
  perform assert('checkout totals the payable amount from the database',
    (r ->> 'amount_cents')::bigint = 12000 and jsonb_array_length(r -> 'lines') = 2);
  perform assert('the payment starts pending',
    (select status = 'pending' and method = 'stripe_card' and created_by = '07100000-0000-0000-0000-000000000003'
     from payments where id = v_payment));
  perform assert('and reserves both charges',
    (select sum(reserved_cents) = 12000 and sum(payable_cents) = 0 from charge_balances
     where charge_id in (id('banquet'), id('picnic'))));

  r2 := create_stripe_payment('07100000-0000-0000-0000-000000000003', '07200000-0000-0000-0000-000000000001',
                              array[id('picnic'), id('banquet'), id('banquet')], 200000);
  perform assert('a second click for the same charges gets the same payment back',
    (r2 ->> 'payment_id')::uuid = v_payment and (r2 ->> 'reused')::boolean
    and r2 ->> 'expires_at' = r ->> 'expires_at');
  perform assert_raises('a different checkout cannot take charges already being paid',
    format('select create_stripe_payment(%L, %L, array[%L]::uuid[], 200000)',
      '07100000-0000-0000-0000-000000000003', '07200000-0000-0000-0000-000000000001', id('banquet')),
    '23514');

  perform attach_checkout_session(v_payment, 'cs_test_1');
  perform attach_checkout_session(v_payment, 'cs_test_1');
  perform assert('attaching the same session twice is harmless',
    (select stripe_checkout_session_id = 'cs_test_1' from payments where id = v_payment));
  perform assert_raises('a payment cannot get a second session',
    format('select attach_checkout_session(%L, %L)', v_payment, 'cs_other'), '23514');

  -- Bank debit: completed but not settled.
  perform assert('a completed bank-debit checkout moves to processing',
    sync_stripe_payment(v_payment, 'processing', 'pi_test_1', 'stripe_ach', 'us_bank_account'));
  perform assert('processing money stays reserved, not paid',
    (select reserved_cents = 12000 and paid_cents = 0 from member_reunion_balances
     where payer_member_id = '07100000-0000-0000-0000-000000000003'));
  perform assert('success settles it',
    sync_stripe_payment(v_payment, 'succeeded', 'pi_test_1', null, null, 87));
  perform assert('and records the intent, fee and paid time',
    (select status = 'succeeded' and stripe_payment_intent_id = 'pi_test_1' and stripe_fee_cents = 87
       and method = 'stripe_ach' and paid_at is not null from payments where id = v_payment));
  perform assert('a replayed success does nothing',
    not sync_stripe_payment(v_payment, 'succeeded', 'pi_test_1'));
  perform assert('a late "processing" event cannot move it backwards',
    not sync_stripe_payment(v_payment, 'processing', 'pi_test_1'));
  perform assert('and the refusal is audited',
    exists (select 1 from payment_audit_log where entity_id = v_payment and action = 'transition_refused'
            and from_status = 'succeeded' and to_status = 'processing'));
  perform assert('Mia now owes only the tea',
    (select owed_cents = 12025 and paid_cents = 12000 and payable_cents = 25 from member_reunion_balances
     where payer_member_id = '07100000-0000-0000-0000-000000000003'));
end $$;

-- ---- an abandoned checkout releases what it held ----
do $$
declare r jsonb; v_payment uuid;
begin
  r := create_stripe_payment('07100000-0000-0000-0000-000000000004', '07200000-0000-0000-0000-000000000001',
                             array[id('ned')], 200000);
  v_payment := (r ->> 'payment_id')::uuid;
  perform attach_checkout_session(v_payment, 'cs_test_ned');
  perform assert('an expired session cancels the payment',
    sync_stripe_payment(v_payment, 'canceled', null, null, null, null, 'Checkout expired'));
  perform assert('and the charge is payable again',
    (select payable_cents = 5000 and reserved_cents = 0 from charge_balances where charge_id = id('ned')));
  perform assert('a cancelled payment cannot later succeed',
    not sync_stripe_payment(v_payment, 'succeeded', 'pi_late'));

  -- A reservation whose Stripe call never came back.
  r := create_stripe_payment('07100000-0000-0000-0000-000000000004', '07200000-0000-0000-0000-000000000001',
                             array[id('ned')], 200000);
  v_payment := (r ->> 'payment_id')::uuid;
  update payments set created_at = now() - interval '10 minutes', stripe_session_expires_at = now() - interval '1 minute'
  where id = v_payment;
  r := create_stripe_payment('07100000-0000-0000-0000-000000000004', '07200000-0000-0000-0000-000000000001',
                             array[id('ned')], 200000);
  perform assert('a reservation with no session after five minutes is failed and replaced',
    (select status = 'failed' from payments where id = v_payment)
    and (r ->> 'payment_id')::uuid <> v_payment and not (r ->> 'reused')::boolean);
  perform sync_stripe_payment((r ->> 'payment_id')::uuid, 'failed', null, null, null, null, 'card declined');
end $$;

-- ============================================================
-- manual payments
-- ============================================================
do $$
declare v_payment uuid; v_other uuid;
begin
  perform assert_raises('a member cannot record a payment for someone else',
    format('select create_manual_payment(%L, %L, %L, array[%L]::uuid[], 5000, %L)',
      '07100000-0000-0000-0000-000000000003', '07100000-0000-0000-0000-000000000004',
      '07200000-0000-0000-0000-000000000001', id('ned'), 'zelle'), '42501');
  perform assert_raises('committee cannot record one either',
    format('select create_manual_payment(%L, %L, %L, array[%L]::uuid[], 5000, %L)',
      '07100000-0000-0000-0000-000000000002', '07100000-0000-0000-0000-000000000004',
      '07200000-0000-0000-0000-000000000001', id('ned'), 'zelle'), '42501');
  perform assert_raises('a manual payment cannot use a Stripe method',
    format('select create_manual_payment(%L, %L, %L, array[%L]::uuid[], 5000, %L)',
      '07100000-0000-0000-0000-000000000004', '07100000-0000-0000-0000-000000000004',
      '07200000-0000-0000-0000-000000000001', id('ned'), 'stripe_card'), '22023');
  perform assert_raises('nobody can report more than is owed',
    format('select create_manual_payment(%L, %L, %L, array[%L]::uuid[], 5001, %L)',
      '07100000-0000-0000-0000-000000000004', '07100000-0000-0000-0000-000000000004',
      '07200000-0000-0000-0000-000000000001', id('ned'), 'zelle'), '23514');

  -- Ned reports $30 by Zelle.
  v_payment := create_manual_payment('07100000-0000-0000-0000-000000000004', '07100000-0000-0000-0000-000000000004',
    '07200000-0000-0000-0000-000000000001', array[id('ned')], 3000, 'zelle', 'ZEL-123');
  perform assert('a self-reported payment waits for a treasurer',
    (select status = 'pending_confirmation' and confirmed_by is null and manual_reference = 'ZEL-123'
     from payments where id = v_payment));
  perform assert('and holds the amount while it waits',
    (select reserved_cents = 3000 and payable_cents = 2000 from charge_balances where charge_id = id('ned')));

  perform assert_raises('committee cannot confirm',
    format('select confirm_manual_payment(%L, %L)', '07100000-0000-0000-0000-000000000002', v_payment), '42501');
  perform assert('a treasurer confirms it',
    confirm_manual_payment('07100000-0000-0000-0000-000000000001', v_payment));
  perform assert('confirmation records who and settles the money',
    (select status = 'succeeded' and confirmed_by = '07100000-0000-0000-0000-000000000001' from payments where id = v_payment)
    and (select paid_cents = 3000 from charge_balances where charge_id = id('ned')));
  perform assert('confirming twice is harmless',
    not confirm_manual_payment('07100000-0000-0000-0000-000000000001', v_payment));

  -- A treasurer records $20 cash for Ned: confirmed at once, by them.
  v_other := create_manual_payment('07100000-0000-0000-0000-000000000001', '07100000-0000-0000-0000-000000000004',
    '07200000-0000-0000-0000-000000000001', array[id('ned')], 2000, 'cash');
  perform assert('a treasurer recording for someone else confirms it at once',
    (select status = 'succeeded' and confirmed_by = '07100000-0000-0000-0000-000000000001'
       and created_by = '07100000-0000-0000-0000-000000000001' from payments where id = v_other));
  perform assert('Ned is paid up',
    (select payable_cents = 0 and paid_cents = 5000 from charge_balances where charge_id = id('ned')));

  -- The treasurer's own payment still needs someone else.
  insert into signups (sub_event_id, member_id, headcount) values
    ('07300000-0000-0000-0000-000000000002', '07100000-0000-0000-0000-000000000001', 1);
  v_payment := create_manual_payment('07100000-0000-0000-0000-000000000001', '07100000-0000-0000-0000-000000000001',
    '07200000-0000-0000-0000-000000000001',
    array[(select id from charges where payer_member_id = '07100000-0000-0000-0000-000000000001')], 2000, 'check');
  perform assert('a treasurer''s own payment waits too',
    (select status = 'pending_confirmation' from payments where id = v_payment));
  perform assert_raises('a treasurer cannot confirm their own payment',
    format('select confirm_manual_payment(%L, %L)', '07100000-0000-0000-0000-000000000001', v_payment), '42501');
  perform assert_raises('a rejection needs a reason',
    format('select reject_manual_payment(%L, %L, %L)', '07100000-0000-0000-0000-000000000005', v_payment, ' '), '22023');
  perform assert('an admin can reject it',
    reject_manual_payment('07100000-0000-0000-0000-000000000005', v_payment, 'Check bounced'));
  perform assert('a rejected payment releases the charge and keeps the reason',
    (select status = 'rejected' and status_reason = 'Check bounced' from payments where id = v_payment)
    and (select payable_cents = 2000 from charge_balances
         where payer_member_id = '07100000-0000-0000-0000-000000000001'));
  perform assert_raises('a rejected payment cannot be confirmed later',
    format('select confirm_manual_payment(%L, %L)', '07100000-0000-0000-0000-000000000005', v_payment), '23514');
end $$;

-- ============================================================
-- refunds
-- ============================================================
do $$
declare
  v_stripe uuid := (select id from payments where stripe_payment_intent_id = 'pi_test_1');
  v_cash uuid := (select id from payments where method = 'cash');
  v_refund uuid;
begin
  perform assert_raises('committee cannot refund',
    format('select create_refund(%L, %L, 1000, %L)', '07100000-0000-0000-0000-000000000002', v_cash, 'x'), '42501');
  perform assert_raises('a refund needs a reason',
    format('select create_refund(%L, %L, 1000, %L)', '07100000-0000-0000-0000-000000000001', v_cash, ''), '22023');
  perform assert_raises('a refund cannot exceed the payment',
    format('select create_refund(%L, %L, 2001, %L)', '07100000-0000-0000-0000-000000000001', v_cash, 'x'), '23514');

  -- Manual: settles at once.
  v_refund := create_refund('07100000-0000-0000-0000-000000000001', v_cash, 500, 'Overcharged');
  perform assert('a manual refund settles at once',
    (select status = 'succeeded' and requested_by = '07100000-0000-0000-0000-000000000001' from refunds where id = v_refund));
  perform assert('and comes off the charge',
    (select paid_cents = 4500 and payable_cents = 500 from charge_balances where charge_id = id('ned')));
  perform assert('the payment is partially refunded',
    (select status = 'partially_refunded' from payments where id = v_cash));
  perform create_refund('07100000-0000-0000-0000-000000000001', v_cash, 1500, 'Rest of it');
  perform assert('refunding the rest makes it refunded',
    (select status = 'refunded' from payments where id = v_cash));
  perform assert_raises('a fully refunded payment cannot be refunded again',
    format('select create_refund(%L, %L, 1, %L)', '07100000-0000-0000-0000-000000000001', v_cash, 'x'), '23514');

  -- Stripe: pending until Stripe says so, spread over both charges it paid.
  v_refund := create_refund('07100000-0000-0000-0000-000000000005', v_stripe, 6000, 'Cannot come');
  perform assert('a Stripe refund waits for Stripe',
    (select status = 'pending' from refunds where id = v_refund)
    and (select status = 'succeeded' from payments where id = v_stripe));
  perform attach_stripe_refund(v_refund, 're_test_1');
  perform assert_raises('a pending refund still counts against what can be refunded',
    format('select create_refund(%L, %L, 6001, %L)', '07100000-0000-0000-0000-000000000001', v_stripe, 'x'), '23514');
  perform assert('a pending Stripe update changes nothing yet',
    sync_stripe_refund('pi_test_1', 're_test_1', 6000, 'pending'));
  perform assert('success settles it',
    sync_stripe_refund('pi_test_1', 're_test_1', 6000, 'succeeded'));
  perform assert('the refund is split by what each charge held: $50 banquet, $10 picnic',
    (select paid_cents = 5000 from charge_balances where charge_id = id('banquet'))
    and (select paid_cents = 1000 from charge_balances where charge_id = id('picnic')));
  perform assert('a replayed refund event does nothing more',
    sync_stripe_refund('pi_test_1', 're_test_1', 6000, 'succeeded')
    and (select count(*) = 1 from refunds where payment_id = v_stripe)
    and (select paid_cents = 6000 from member_reunion_balances
         where payer_member_id = '07100000-0000-0000-0000-000000000003'));

  -- Refunded from the Stripe dashboard: HomeKin learns of it from the webhook.
  perform assert('a dashboard refund is recorded when the webhook reports it',
    sync_stripe_refund('pi_test_1', 're_dash_1', 6000, 'succeeded'));
  perform assert('with no requester, and the payment fully refunded',
    (select requested_by is null and reason = 'Refunded in Stripe' from refunds where stripe_refund_id = 're_dash_1')
    and (select status = 'refunded' from payments where id = v_stripe));
  perform assert('a refund for a payment that is not ours is ignored',
    not sync_stripe_refund('pi_not_ours', 're_x', 100, 'succeeded'));

  perform assert('every refunded cent is a negative allocation',
    (select -sum(amount_cents) from payment_allocations where refund_id is not null)
      = (select sum(amount_cents) from refunds where status = 'succeeded'));
end $$;

-- ============================================================
-- invariants that hold whoever writes
-- ============================================================
do $$
declare v_payment uuid := (select id from payments where method = 'zelle' and status = 'succeeded');
begin
  perform assert_raises('a payment''s allocations must add up to it',
    format($q$
      do $d$ begin
        insert into payments (reunion_id, payer_member_id, method, amount_cents, status, created_by)
        values (%L, %L, 'zelle', 1000, 'pending_confirmation', %L);
        set constraints all immediate;
      end $d$;
    $q$, '07200000-0000-0000-0000-000000000001', '07100000-0000-0000-0000-000000000004',
         '07100000-0000-0000-0000-000000000004'), '23514');
  perform assert_raises('an allocation cannot cross payers',
    format('insert into payment_allocations (payment_id, charge_id, amount_cents) values (%L, %L, 1)',
      v_payment, id('banquet')), '23514');
  perform assert_raises('a status cannot skip the state machine',
    format('update payments set status = %L where id = %L', 'pending', v_payment), '23514');
  perform assert_raises('an amount cannot change after the fact',
    format('update payments set amount_cents = 1 where id = %L', v_payment), '23514');
  perform assert_raises('a payer cannot confirm their own payment',
    format('update payments set confirmed_by = payer_member_id where id = %L', v_payment), '23514');
  perform assert_raises('a refund allocation must be negative',
    format('insert into payment_allocations (payment_id, charge_id, refund_id, amount_cents) values (%L, %L, %L, 5)',
      v_payment, id('ned'), (select id from refunds limit 1)), '23514');
  perform assert_raises('a charge cannot be negative',
    format('update charges set unit_amount_cents = -1 where id = %L', id('ned')), '23514');
  perform assert_raises('the audit log cannot be edited',
    'update payment_audit_log set action = ''x''', '42501');
end $$;

set role service_role;
do $$
begin
  perform assert_raises('the service role cannot write the audit log directly',
    'insert into payment_audit_log (family_id, actor_type, entity_type, action) select id, ''system'', ''x'', ''x'' from families limit 1',
    '42501');
  perform assert_raises('nor delete from it',
    'delete from payment_audit_log', '42501');
end $$;
reset role;

-- ============================================================
-- cancelling keeps the record
-- ============================================================
do $$
begin
  delete from signups where id = '07400000-0000-0000-0000-000000000002';
  perform assert('a cancelled signup voids its charge and keeps it',
    (select status = 'void' and signup_id is null and void_reason = 'Signup cancelled' from charges where id = id('picnic')));
  delete from signups where id = '07400000-0000-0000-0000-000000000004';
  perform assert('money paid on a cancelled signup becomes a credit',
    (select status = 'void' and credit_cents = 3000 and payable_cents = 0 from charge_balances where charge_id = id('ned')));
  perform assert_raises('a void charge cannot be paid',
    format('select create_stripe_payment(%L, %L, array[%L]::uuid[], 200000)',
      '07100000-0000-0000-0000-000000000003', '07200000-0000-0000-0000-000000000001', id('picnic')),
    '42501');

  delete from sub_events where id = '07300000-0000-0000-0000-000000000001';
  perform assert('deleting an event keeps its paid charges, voided',
    (select status = 'void' and sub_event_id is null from charges where id = id('banquet')));
  perform assert('every money action left an audit row',
    (select count(distinct action) from payment_audit_log) >= 10);
end $$;

-- ============================================================
-- who may call the money functions
-- ============================================================
do $$
declare v_fn text;
begin
  foreach v_fn in array array[
    'create_stripe_payment(uuid,uuid,uuid[],bigint,text)', 'sync_stripe_payment(uuid,text,text,text,text,bigint,text,text)',
    'create_manual_payment(uuid,uuid,uuid,uuid[],bigint,text,text,text,timestamptz)',
    'confirm_manual_payment(uuid,uuid)', 'reject_manual_payment(uuid,uuid,text)',
    'create_refund(uuid,uuid,bigint,text)', 'sync_stripe_refund(text,text,bigint,text,uuid)',
    'payment_audit(uuid,uuid,text,text,uuid,text,text,text,bigint,jsonb)', 'reprice_group_event(uuid)'
  ] loop
    if has_function_privilege('authenticated', v_fn, 'execute') or has_function_privilege('anon', v_fn, 'execute')
       or not has_function_privilege('service_role', v_fn, 'execute') then
      perform assert(v_fn || ' is for the service role only', false);
    end if;
  end loop;
  perform assert('every money function is for the service role only', true);
end $$;

\echo ''
\echo '########## ALL PAYMENTS LEDGER ASSERTIONS PASSED ##########'
