-- Organizer setup (milestone M3): draft creation, wizard saves, receipt
-- confirmation, publishing, PIN attempt tracking and simple rate limits.
-- Secrets (PIN, admin key, recovery code, session tokens) are hashed by the
-- server before they reach these functions; plaintext never enters the DB.

-- A draft has no PIN until it is published.
alter table organizer_credential alter column pin_hash drop not null;
alter table organizer_credential alter column recovery_code_hash drop not null;

-- ---------------------------------------------------------------- helpers
create function fs_require_status(p_outing outing, variadic p_allowed outing_status[])
returns void language plpgsql as $$
begin
  if not (p_outing.status = any(p_allowed)) then
    perform fs_fail('WRONG_STATUS', jsonb_build_object('status', p_outing.status));
  end if;
end $$;

-- True when a confirmed USD↔LBP rate is needed (mixed receipt or cake in the other currency).
create function fs_needs_rate(p_outing uuid)
returns boolean language sql stable as $$
  select exists (
    select 1 from receipt_line rl join receipt r on r.id = rl.receipt_id
     join outing o on o.id = r.outing_id
     where r.outing_id = p_outing and rl.orig_currency <> o.accounting_currency
  ) or exists (
    select 1 from outing o
     where o.id = p_outing and o.cake_source = 'separate'
       and o.cake_amount_minor > 0 and o.cake_currency <> o.accounting_currency
  )
$$;

create function fs_has_rate(p_outing uuid)
returns boolean language sql stable as $$
  select exists (select 1 from exchange_rate where outing_id = p_outing and superseded_at is null)
$$;

-- ---------------------------------------------------------------- rate limiting
-- Fixed-window counter. Returns true when the call is allowed.
create function hit_rate_limit(p_key text, p_limit int, p_window_seconds int)
returns boolean language plpgsql as $$
declare v rate_limit_bucket;
begin
  insert into rate_limit_bucket(key, count, window_start) values (p_key, 0, now())
  on conflict (key) do nothing;
  select * into v from rate_limit_bucket where key = p_key for update;
  if v.window_start < now() - make_interval(secs => p_window_seconds) then
    update rate_limit_bucket set count = 1, window_start = now() where key = p_key;
    return true;
  end if;
  if v.count >= p_limit then return false; end if;
  update rate_limit_bucket set count = count + 1 where key = p_key;
  return true;
end $$;

-- ---------------------------------------------------------------- PIN attempts
-- Call after verifying a PIN. 5 failures → 15 min lock, doubling per further
-- 5 failures, capped at 24 h. Success resets the counter.
create function record_pin_attempt(p_outing uuid, p_success boolean)
returns jsonb language plpgsql as $$
declare v organizer_credential; v_lock timestamptz;
begin
  select * into v from organizer_credential where outing_id = p_outing for update;
  if not found then perform fs_fail('NOT_FOUND', jsonb_build_object('entity', 'credential')); end if;
  if p_success then
    update organizer_credential set failed_attempts = 0, locked_until = null where outing_id = p_outing;
    return jsonb_build_object('locked_until', null, 'attempts_left', 5);
  end if;
  v.failed_attempts := v.failed_attempts + 1;
  if v.failed_attempts % 5 = 0 then
    v_lock := now() + least(
      interval '15 minutes' * power(2, v.failed_attempts / 5 - 1),
      interval '24 hours');
  end if;
  update organizer_credential
     set failed_attempts = v.failed_attempts, locked_until = coalesce(v_lock, locked_until)
   where outing_id = p_outing;
  perform fs_audit(p_outing, 'system', null, 'organizer.pin_failed', 'outing', p_outing, null,
                   jsonb_build_object('failed_attempts', v.failed_attempts, 'locked_until', v_lock));
  return jsonb_build_object('locked_until', v_lock, 'attempts_left', 5 - v.failed_attempts % 5);
end $$;

-- Set a new PIN (and optionally a new recovery code); signs out every organizer device.
create function set_organizer_pin(p_outing uuid, p_pin_hash text, p_recovery_hash text)
returns void language plpgsql as $$
begin
  perform fs_lock_outing(p_outing);
  update organizer_credential
     set pin_hash = p_pin_hash,
         recovery_code_hash = coalesce(p_recovery_hash, recovery_code_hash),
         failed_attempts = 0, locked_until = null, pin_updated_at = now()
   where outing_id = p_outing;
  update organizer_session set revoked_at = now()
   where outing_id = p_outing and revoked_at is null;
  perform fs_audit(p_outing, 'organizer', null, 'organizer.pin_reset', 'outing', p_outing, null, null);
  perform fs_bump(p_outing);
end $$;

-- ---------------------------------------------------------------- step 1: create
create function create_outing_draft(
  p_slug text, p_admin_key_hash text, p_title text, p_date date, p_place text,
  p_expected int, p_session_hash text, p_session_expires timestamptz)
returns jsonb language plpgsql as $$
declare v_outing uuid; v_session uuid;
begin
  insert into outing(public_slug, admin_key_hash, title, celebration_date, place_name, expected_attendees)
  values (p_slug, p_admin_key_hash, trim(p_title), p_date, trim(coalesce(p_place, '')), p_expected)
  returning id into v_outing;
  insert into organizer_credential(outing_id) values (v_outing);
  insert into receipt(outing_id) values (v_outing);
  insert into organizer_session(outing_id, token_hash, expires_at)
  values (v_outing, p_session_hash, p_session_expires)
  returning id into v_session;
  perform fs_audit(v_outing, 'organizer', v_session, 'outing.created', 'outing', v_outing, null,
                   jsonb_build_object('title', p_title));
  return jsonb_build_object('outing_id', v_outing, 'session_id', v_session);
end $$;

create function save_outing_details(
  p_outing uuid, p_title text, p_date date, p_place text, p_expected int)
returns jsonb language plpgsql as $$
declare v outing;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'draft', 'open', 'reopened');
  update outing
     set title = trim(p_title), celebration_date = p_date,
         place_name = trim(coalesce(p_place, '')), expected_attendees = p_expected
   where id = p_outing;
  perform fs_audit(p_outing, 'organizer', null, 'outing.details_saved', 'outing', p_outing, null, null);
  return jsonb_build_object('version', fs_bump(p_outing));
end $$;

-- ---------------------------------------------------------------- step 2: people & cake
-- p_people: [{id?, first_name, last_name, nickname, display_name, name_key, is_birthday}]
-- Replaces the prefilled list (draft only — nobody has claimed anything yet).
create function save_setup_people(
  p_outing uuid, p_people jsonb, p_cake_amount bigint, p_cake_currency currency_code)
returns jsonb language plpgsql as $$
declare v outing; p jsonb; v_ids uuid[] := '{}'; v_id uuid;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'draft');
  if jsonb_typeof(p_people) <> 'array' or jsonb_array_length(p_people) > 60 then
    perform fs_fail('INVALID_PEOPLE');
  end if;
  if not exists (select 1 from jsonb_array_elements(p_people) e where (e->>'is_birthday')::boolean) then
    perform fs_fail('NO_BIRTHDAY_GUEST');
  end if;
  if p_cake_amount is null or p_cake_amount < 0 then perform fs_fail('INVALID_CAKE'); end if;

  -- Ids the caller wants to keep; everyone else in the draft is removed.
  select coalesce(array_agg((e->>'id')::uuid), '{}') into v_ids
    from jsonb_array_elements(p_people) e where e->>'id' is not null;
  delete from participant where outing_id = p_outing and not (id = any(v_ids));

  -- Clear name keys first so swapping names between rows can't collide mid-update.
  update participant set name_key = id::text where outing_id = p_outing;

  for p in select * from jsonb_array_elements(p_people) loop
    begin
      if p->>'id' is not null then
        update participant
           set first_name = p->>'first_name', last_name = coalesce(p->>'last_name', ''),
               nickname = coalesce(p->>'nickname', ''), display_name = p->>'display_name',
               name_key = p->>'name_key', is_birthday = (p->>'is_birthday')::boolean,
               is_contributor = not (p->>'is_birthday')::boolean
         where id = (p->>'id')::uuid and outing_id = p_outing
        returning id into v_id;
        if v_id is null then perform fs_fail('NOT_FOUND', jsonb_build_object('entity', 'participant')); end if;
      else
        insert into participant(outing_id, first_name, last_name, nickname, display_name,
                                name_key, is_birthday, is_contributor, source)
        values (p_outing, p->>'first_name', coalesce(p->>'last_name', ''), coalesce(p->>'nickname', ''),
                p->>'display_name', p->>'name_key', (p->>'is_birthday')::boolean,
                not (p->>'is_birthday')::boolean, 'prefilled');
      end if;
    exception when unique_violation then
      perform fs_fail('DUPLICATE_NAME', jsonb_build_object('name', p->>'display_name'));
    end;
  end loop;

  update outing
     set cake_amount_minor = case when cake_source = 'receipt_line' then 0 else p_cake_amount end,
         cake_currency = p_cake_currency,
         cake_source = (case when cake_source = 'receipt_line' then 'receipt_line'
                             when p_cake_amount > 0 then 'separate' else 'none' end)::cake_source
   where id = p_outing;
  perform fs_audit(p_outing, 'organizer', null, 'outing.people_saved', 'outing', p_outing, null,
                   jsonb_build_object('count', jsonb_array_length(p_people), 'cake', p_cake_amount));
  return jsonb_build_object('version', fs_bump(p_outing));
end $$;

-- ---------------------------------------------------------------- exchange rate
-- 1 USD = p_rate LBP, typed and confirmed by the organizer.
create function set_exchange_rate(p_outing uuid, p_rate numeric)
returns jsonb language plpgsql as $$
declare v outing; v_old exchange_rate; v_new uuid;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'draft', 'open', 'reopened');
  if p_rate is null or p_rate <= 0 then perform fs_fail('INVALID_RATE'); end if;
  select * into v_old from exchange_rate where outing_id = p_outing and superseded_at is null for update;
  if v_old.id is not null and v_old.rate = p_rate then
    return jsonb_build_object('rate_id', v_old.id, 'version', v.version);
  end if;
  if v_old.id is not null then
    update exchange_rate set superseded_at = now() where id = v_old.id;
  end if;
  insert into exchange_rate(outing_id, rate) values (p_outing, p_rate) returning id into v_new;
  perform fs_audit(p_outing, 'organizer', null, 'rate.confirmed', 'exchange_rate', v_new,
                   case when v_old.id is null then null else jsonb_build_object('rate', v_old.rate) end,
                   jsonb_build_object('rate', p_rate));
  return jsonb_build_object('rate_id', v_new, 'version', fs_bump(p_outing));
end $$;

-- ---------------------------------------------------------------- step 3: receipt
-- Replaces the draft receipt's lines and charges. Amounts arrive already
-- converted (line_total_minor) by the server using the confirmed rate.
create function save_receipt_draft(
  p_outing uuid, p_currency currency_code, p_printed_total bigint,
  p_lines jsonb, p_adjustments jsonb)
returns jsonb language plpgsql as $$
declare v outing; v_receipt receipt; v_has_cake boolean;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'draft');
  select * into v_receipt from receipt where outing_id = p_outing for update;
  if v_receipt.status <> 'draft' then perform fs_fail('RECEIPT_CONFIRMED'); end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) > 200
     or jsonb_typeof(p_adjustments) <> 'array' or jsonb_array_length(p_adjustments) > 20 then
    perform fs_fail('INVALID_RECEIPT');
  end if;
  if p_printed_total is not null and p_printed_total < 0 then perform fs_fail('INVALID_RECEIPT'); end if;

  update outing set accounting_currency = p_currency where id = p_outing;
  -- Mixed-currency lines need a confirmed rate.
  if exists (select 1 from jsonb_array_elements(p_lines) l where l->>'orig_currency' <> p_currency::text)
     and not fs_has_rate(p_outing) then
    perform fs_fail('RATE_REQUIRED');
  end if;

  delete from receipt_adjustment where receipt_id = v_receipt.id;
  delete from receipt_line where receipt_id = v_receipt.id;

  insert into receipt_line(receipt_id, position, name, category, quantity, orig_currency,
                           orig_unit_minor, orig_line_total_minor, line_total_minor,
                           conversion_residue, is_cake)
  select v_receipt.id, ord - 1, l->>'name', (l->>'category')::line_category, (l->>'quantity')::int,
         (l->>'orig_currency')::currency_code, (l->>'orig_unit_minor')::bigint,
         (l->>'orig_line_total_minor')::bigint, (l->>'line_total_minor')::bigint,
         l->>'conversion_residue', coalesce((l->>'is_cake')::boolean, false)
    from jsonb_array_elements(p_lines) with ordinality as t(l, ord);

  insert into receipt_adjustment(receipt_id, position, kind, label, amount_minor, treatment, scope, rule)
  select v_receipt.id, ord - 1, (a->>'kind')::adjustment_kind, a->>'label', (a->>'amount_minor')::bigint,
         (a->>'treatment')::adjustment_treatment, 'receipt',
         coalesce((a->>'rule')::allocation_rule, 'proportional')
    from jsonb_array_elements(p_adjustments) with ordinality as t(a, ord);

  update receipt set printed_total_minor = p_printed_total, printed_currency = p_currency,
                     version = version + 1
   where id = v_receipt.id;

  -- A cake printed on the receipt replaces the separately entered cake price.
  select exists (select 1 from jsonb_array_elements(p_lines) l where (l->>'is_cake')::boolean)
    into v_has_cake;
  update outing
     set cake_source = (case when v_has_cake then 'receipt_line'
                             when cake_source = 'receipt_line' then 'none'
                             else cake_source::text end)::cake_source,
         cake_amount_minor = case when v_has_cake then 0 else cake_amount_minor end
   where id = p_outing;

  perform fs_audit(p_outing, 'organizer', null, 'receipt.saved', 'receipt', v_receipt.id, null,
                   jsonb_build_object('lines', jsonb_array_length(p_lines),
                                      'adjustments', jsonb_array_length(p_adjustments)));
  return jsonb_build_object('version', fs_bump(p_outing));
end $$;

-- Lock the digital receipt once it matches the printed total exactly.
create function confirm_receipt(p_outing uuid)
returns jsonb language plpgsql as $$
declare v outing; v_receipt receipt; v_computed bigint;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'draft');
  select * into v_receipt from receipt where outing_id = p_outing for update;
  if v_receipt.status = 'confirmed' then
    return jsonb_build_object('status', 'confirmed', 'version', v.version);
  end if;
  if not exists (select 1 from receipt_line where receipt_id = v_receipt.id) then
    perform fs_fail('RECEIPT_EMPTY');
  end if;
  if v_receipt.printed_total_minor is null then perform fs_fail('PRINTED_TOTAL_REQUIRED'); end if;
  select coalesce((select sum(line_total_minor) from receipt_line where receipt_id = v_receipt.id), 0)
       + coalesce((select sum(amount_minor) from receipt_adjustment
                    where receipt_id = v_receipt.id and treatment = 'additive'), 0)
    into v_computed;
  if v_computed <> v_receipt.printed_total_minor then
    perform fs_fail('RECEIPT_MISMATCH', jsonb_build_object(
      'computed', v_computed, 'printed', v_receipt.printed_total_minor));
  end if;
  update receipt set status = 'confirmed', confirmed_at = now(), version = version + 1
   where id = v_receipt.id;
  perform fs_audit(p_outing, 'organizer', null, 'receipt.confirmed', 'receipt', v_receipt.id, null,
                   jsonb_build_object('total', v_computed));
  return jsonb_build_object('status', 'confirmed', 'version', fs_bump(p_outing));
end $$;

-- Go back to editing a confirmed receipt (only before the outing is shared).
create function reopen_receipt_draft(p_outing uuid)
returns jsonb language plpgsql as $$
declare v outing;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'draft');
  update receipt set status = 'draft', confirmed_at = null, version = version + 1
   where outing_id = p_outing;
  perform fs_audit(p_outing, 'organizer', null, 'receipt.unlocked', 'receipt', null, null, null);
  return jsonb_build_object('version', fs_bump(p_outing));
end $$;

-- ---------------------------------------------------------------- step 4: money
-- p_rules: [{id, rule}] — allocation rule per receipt charge.
create function save_money_settings(
  p_outing uuid, p_tip_rate_bp int, p_lbp_payment_unit bigint, p_rules jsonb)
returns jsonb language plpgsql as $$
declare v outing; r jsonb;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'draft', 'open', 'reopened');
  if p_tip_rate_bp is null or p_tip_rate_bp < 0 or p_tip_rate_bp > 10000 then
    perform fs_fail('INVALID_TIP');
  end if;
  if p_lbp_payment_unit not in (1, 1000, 5000, 10000) then perform fs_fail('INVALID_PAYMENT_UNIT'); end if;
  update outing set tip_rate_bp = p_tip_rate_bp, lbp_payment_unit = p_lbp_payment_unit where id = p_outing;
  for r in select * from jsonb_array_elements(coalesce(p_rules, '[]'::jsonb)) loop
    if r->>'rule' not in ('proportional', 'equal') then perform fs_fail('INVALID_RULE'); end if;
    update receipt_adjustment ra set rule = (r->>'rule')::allocation_rule
      from receipt rc
     where ra.id = (r->>'id')::uuid and ra.receipt_id = rc.id and rc.outing_id = p_outing;
  end loop;
  perform fs_audit(p_outing, 'organizer', null, 'outing.money_saved', 'outing', p_outing, null,
                   jsonb_build_object('tip_rate_bp', p_tip_rate_bp));
  return jsonb_build_object('version', fs_bump(p_outing));
end $$;

-- ---------------------------------------------------------------- step 5: publish
create function publish_outing(
  p_outing uuid, p_pin_hash text, p_recovery_hash text, p_admin_key_hash text)
returns jsonb language plpgsql as $$
declare v outing;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'draft');
  if not exists (select 1 from receipt where outing_id = p_outing and status = 'confirmed') then
    perform fs_fail('RECEIPT_NOT_CONFIRMED');
  end if;
  if not exists (select 1 from participant where outing_id = p_outing and is_birthday) then
    perform fs_fail('NO_BIRTHDAY_GUEST');
  end if;
  if fs_needs_rate(p_outing) and not fs_has_rate(p_outing) then perform fs_fail('RATE_REQUIRED'); end if;
  if coalesce(length(p_pin_hash), 0) < 20 or coalesce(length(p_recovery_hash), 0) < 20
     or coalesce(length(p_admin_key_hash), 0) < 20 then
    perform fs_fail('INVALID_CREDENTIALS');
  end if;
  update organizer_credential
     set pin_hash = p_pin_hash, recovery_code_hash = p_recovery_hash,
         failed_attempts = 0, locked_until = null, pin_updated_at = now()
   where outing_id = p_outing;
  update outing set admin_key_hash = p_admin_key_hash, status = 'open' where id = p_outing;
  perform fs_audit(p_outing, 'organizer', null, 'outing.published', 'outing', p_outing, null, null);
  return jsonb_build_object('status', 'open', 'version', fs_bump(p_outing));
end $$;

-- ---------------------------------------------------------------- lock down
revoke execute on all functions in schema public from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on all functions in schema public from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on all functions in schema public to service_role';
  end if;
end $$;
