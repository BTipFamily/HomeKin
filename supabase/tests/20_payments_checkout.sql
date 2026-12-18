\set ON_ERROR_STOP on

-- 041: attaching a Checkout Session only to a pending payment, and disputes.

create or replace function assert(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %', label; end if;
end $$;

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

-- ---- fixture ----
delete from members;
delete from reunions;
delete from auth.users;
delete from families where slug = 'fam-20';

insert into families (id, name, slug, status) values
  ('20f00000-0000-0000-0000-000000000001', 'Family 20', 'fam-20', 'active');
insert into members (id, family_id, name, email, role) values
  ('20100000-0000-0000-0000-000000000001', '20f00000-0000-0000-0000-000000000001', 'Pat', 'pat@x.com', 'member');
insert into reunions (id, family_id, name, year) values
  ('20200000-0000-0000-0000-000000000001', '20f00000-0000-0000-0000-000000000001', 'R', 2027);
insert into sub_events (id, reunion_id, name, date, cost_per_person) values
  ('20300000-0000-0000-0000-000000000001', '20200000-0000-0000-0000-000000000001', 'Banquet', '2027-08-01', 40);
insert into signups (sub_event_id, member_id, headcount) values
  ('20300000-0000-0000-0000-000000000001', '20100000-0000-0000-0000-000000000001', 2);

create or replace function t20_start() returns uuid language sql as $$
  select (create_stripe_payment(
    '20100000-0000-0000-0000-000000000001', '20200000-0000-0000-0000-000000000001',
    array(select id from charges where payer_member_id = '20100000-0000-0000-0000-000000000001'),
    200000) ->> 'payment_id')::uuid
$$;

create or replace function t20_paid_cents() returns bigint language sql as $$
  select paid_cents from charge_balances where payer_member_id = '20100000-0000-0000-0000-000000000001'
$$;

create or replace function t20_status(p uuid) returns text language sql as $$
  select status from payments where id = p
$$;

-- ---- attaching a session ----

do $$
declare a uuid; b uuid;
begin
  -- A reservation written off (the route's Stripe call failed) takes no session.
  a := t20_start();
  perform sync_stripe_payment(a, 'failed', null, null, null, null, 'Checkout could not be opened', 'system');
  perform assert_raises('a failed payment refuses a checkout session',
    format('select attach_checkout_session(%L, %L)', a, 'cs_late'), '23514');
  perform assert('and keeps no session',
    (select stripe_checkout_session_id from payments where id = a) is null);

  b := t20_start();
  perform attach_checkout_session(b, 'cs_b');
  perform assert('a pending payment takes its session',
    (select stripe_checkout_session_id from payments where id = b) = 'cs_b');
  perform attach_checkout_session(b, 'cs_b');
  perform assert('attaching the same session again is a no-op', true);
  perform assert_raises('a second, different session is refused',
    format('select attach_checkout_session(%L, %L)', b, 'cs_other'), '23514');

  perform sync_stripe_payment(b, 'succeeded', 'pi_b');
  perform assert('the card payment pays the charge', t20_paid_cents() = 8000);
end $$;

-- ---- disputes ----

do $$
declare b uuid := (select id from payments where stripe_payment_intent_id = 'pi_b'); r jsonb;
begin
  perform assert('a dispute on someone else''s intent is not ours',
    stripe_dispute('pi_unknown', 'dp_x', 'created', 'needs_response') is null);

  r := stripe_dispute('pi_b', 'dp_1', 'created', 'needs_response');
  perform assert('an opened dispute marks the payment disputed', t20_status(b) = 'disputed');
  perform assert('and reports the change with the family and reunion',
    (r ->> 'changed')::boolean and r ->> 'family_id' = '20f00000-0000-0000-0000-000000000001'
      and r ->> 'reunion_id' = '20200000-0000-0000-0000-000000000001');
  perform assert('a replayed dispute event changes nothing',
    not (stripe_dispute('pi_b', 'dp_1', 'created', 'needs_response') ->> 'changed')::boolean);
  perform assert('a disputed payment still counts as paid', t20_paid_cents() = 8000);

  perform assert('a status Stripe does not close with changes nothing',
    not (stripe_dispute('pi_b', 'dp_1', 'closed', 'under_review') ->> 'changed')::boolean
      and t20_status(b) = 'disputed');

  r := stripe_dispute('pi_b', 'dp_1', 'closed', 'won');
  perform assert('a won dispute returns the payment to succeeded',
    (r ->> 'changed')::boolean and t20_status(b) = 'succeeded');

  perform stripe_dispute('pi_b', 'dp_2', 'created', 'needs_response');
  r := stripe_dispute('pi_b', 'dp_2', 'closed', 'lost');
  perform assert('a lost dispute ends the payment refunded',
    (r ->> 'changed')::boolean and t20_status(b) = 'refunded');
  perform assert('with a refund for everything it held, naming the dispute',
    (select amount_cents from refunds where payment_id = b and reason like 'Dispute lost (dp_2)%') = 8000
      and (select status from refunds where payment_id = b and reason like 'Dispute lost%') = 'succeeded');
  perform assert('so the charge is owed again', t20_paid_cents() = 0
    and (select payable_cents from charge_balances
         where payer_member_id = '20100000-0000-0000-0000-000000000001') = 8000);
  perform assert('a replayed lost event changes nothing and refunds nothing twice',
    not (stripe_dispute('pi_b', 'dp_2', 'closed', 'lost') ->> 'changed')::boolean
      and (select count(*) from refunds where payment_id = b) = 1);
  perform assert('the loss is in the audit log',
    exists (select 1 from payment_audit_log where action = 'dispute_lost'));
end $$;

-- ---- a dispute on a payment already partly refunded ----

do $$
declare c uuid;
begin
  c := t20_start();
  perform attach_checkout_session(c, 'cs_c');
  perform sync_stripe_payment(c, 'succeeded', 'pi_c');
  perform sync_stripe_refund('pi_c', 're_c', 1000, 'succeeded');
  perform assert('a partial refund leaves the payment partly refunded',
    t20_status(c) = 'partially_refunded');

  perform stripe_dispute('pi_c', 'dp_3', 'created', 'needs_response');
  perform assert('a partly refunded payment can be disputed', t20_status(c) = 'disputed');
  perform stripe_dispute('pi_c', 'dp_3', 'closed', 'won');
  perform assert('winning goes back to partly refunded, not succeeded',
    t20_status(c) = 'partially_refunded');

  perform stripe_dispute('pi_c', 'dp_4', 'created', 'needs_response');
  perform stripe_dispute('pi_c', 'dp_4', 'closed', 'lost');
  perform assert('losing refunds only what was left',
    (select amount_cents from refunds where payment_id = c and reason like 'Dispute lost%') = 7000
      and t20_status(c) = 'refunded' and t20_paid_cents() = 0);
end $$;

-- ---- who may call ----

do $$
begin
  perform assert('signed-in users cannot open or settle disputes',
    not has_function_privilege('authenticated', 'stripe_dispute(text,text,text,text)', 'execute'));
  perform assert('signed-in users cannot attach sessions',
    not has_function_privilege('authenticated', 'attach_checkout_session(uuid,text)', 'execute'));
  perform assert('the service role can do both',
    has_function_privilege('service_role', 'stripe_dispute(text,text,text,text)', 'execute')
      and has_function_privilege('service_role', 'attach_checkout_session(uuid,text)', 'execute'));
end $$;

drop function t20_start();
drop function t20_paid_cents();
drop function t20_status(uuid);
