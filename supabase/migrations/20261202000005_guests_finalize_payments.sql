-- Guests (M5), organizer exception handling + finalization (M6),
-- reopening (M8) and payments (M8).

-- ---------------------------------------------------------------- consistent read
-- Everything the calculation engine and the screens need, read in ONE statement
-- so it is a consistent snapshot. Money is returned as text (bigint-safe).
-- The server filters this before anything reaches a guest's browser.
create function outing_state(p_outing uuid)
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'id', o.id,
    'public_slug', o.public_slug,
    'title', o.title,
    'celebration_date', o.celebration_date,
    'place_name', o.place_name,
    'expected_attendees', o.expected_attendees,
    'status', o.status,
    'version', o.version,
    'current_revision', o.current_revision,
    'currency', o.accounting_currency,
    'tip_rate_bp', o.tip_rate_bp,
    'cake_amount_minor', o.cake_amount_minor::text,
    'cake_currency', o.cake_currency,
    'cake_source', o.cake_source,
    'lbp_payment_unit', o.lbp_payment_unit::text,
    'rate', (select jsonb_build_object('id', id, 'rate', rate::text)
               from exchange_rate where outing_id = o.id and superseded_at is null),
    'receipt_status', (select status from receipt where outing_id = o.id),
    'printed_total_minor', (select printed_total_minor::text from receipt where outing_id = o.id),
    'participants', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'display_name', p.display_name, 'first_name', p.first_name,
        'is_birthday', p.is_birthday, 'is_contributor', p.is_contributor,
        'attended', p.attended, 'source', p.source, 'progress', p.progress,
        'joined', exists (select 1 from participant_session s
                           where s.participant_id = p.id and s.revoked_at is null and s.expires_at > now())
      ) order by p.created_at)
      from participant p where p.outing_id = o.id), '[]'::jsonb),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', rl.id, 'name', rl.name, 'category', rl.category, 'quantity', rl.quantity,
        'line_total_minor', rl.line_total_minor::text, 'is_cake', rl.is_cake,
        'reserved_units', rl.reserved_units, 'allocated_units', rl.allocated_units
      ) order by rl.position)
      from receipt_line rl join receipt r on r.id = rl.receipt_id where r.outing_id = o.id), '[]'::jsonb),
    'adjustments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', ra.id, 'kind', ra.kind, 'label', ra.label, 'amount_minor', ra.amount_minor::text,
        'treatment', ra.treatment, 'scope', ra.scope, 'line_id', ra.line_id, 'rule', ra.rule,
        'manual_shares', (select jsonb_object_agg(ms.participant_id, ms.amount_minor::text)
                            from adjustment_manual_share ms where ms.adjustment_id = ra.id)
      ) order by ra.position)
      from receipt_adjustment ra join receipt r on r.id = ra.receipt_id where r.outing_id = o.id), '[]'::jsonb),
    'allocations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'line_id', a.line_id, 'units', a.units, 'kind', a.kind, 'source', a.source,
        'status', a.status, 'initiator_id', a.initiator_id, 'supersedes_id', a.supersedes_id,
        'expires_at', a.expires_at, 'hold_until', a.hold_until, 'created_at', a.created_at,
        'members', (select jsonb_agg(jsonb_build_object('participant_id', m.participant_id, 'response', m.response))
                      from allocation_member m where m.allocation_id = a.id)
      ) order by a.created_at)
      from allocation a
     where a.outing_id = o.id and a.status in ('pending', 'rejected', 'confirmed', 'organizer_assigned')), '[]'::jsonb),
    'access_requests', coalesce((
      select jsonb_agg(jsonb_build_object('id', ar.id, 'participant_id', ar.participant_id, 'created_at', ar.created_at))
        from access_request ar where ar.outing_id = o.id and ar.status = 'pending'), '[]'::jsonb)
  )
  from outing o where o.id = p_outing
$$;

-- ---------------------------------------------------------------- guest joining
create function fs_guest_session(p_participant uuid, p_session_hash text, p_expires timestamptz)
returns void language plpgsql as $$
begin
  insert into participant_session(participant_id, token_hash, expires_at)
  values (p_participant, p_session_hash, p_expires);
  update participant
     set progress = case when progress = 'invited' then 'joined'::participant_progress else progress end,
         joined_at = coalesce(joined_at, now())
   where id = p_participant;
end $$;

-- Tap your (prefilled) name. Refused if someone already holds that name.
create function guest_join_existing(
  p_outing uuid, p_participant uuid, p_session_hash text, p_expires timestamptz)
returns jsonb language plpgsql as $$
declare v outing;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'open', 'reopened');
  perform fs_require_participant(p_outing, p_participant);
  if exists (select 1 from participant_session
              where participant_id = p_participant and revoked_at is null and expires_at > now()) then
    perform fs_fail('ALREADY_JOINED');
  end if;
  perform fs_guest_session(p_participant, p_session_hash, p_expires);
  perform fs_audit(p_outing, 'guest', p_participant, 'guest.joined', 'participant', p_participant, null, null);
  return jsonb_build_object('participant_id', p_participant, 'version', fs_bump(p_outing));
end $$;

-- "I'm not on the list": add yourself.
create function guest_join_new(
  p_outing uuid, p_first text, p_last text, p_nickname text, p_display text, p_name_key text,
  p_session_hash text, p_expires timestamptz)
returns jsonb language plpgsql as $$
declare v outing; v_id uuid;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'open', 'reopened');
  if (select count(*) from participant where outing_id = p_outing and attended) >= v.expected_attendees + 5 then
    perform fs_fail('OUTING_FULL');
  end if;
  begin
    insert into participant(outing_id, first_name, last_name, nickname, display_name, name_key,
                            is_birthday, is_contributor, source)
    values (p_outing, trim(p_first), trim(coalesce(p_last, '')), trim(coalesce(p_nickname, '')),
            p_display, p_name_key, false, true, 'self_joined')
    returning id into v_id;
  exception when unique_violation then
    perform fs_fail('DUPLICATE_NAME', jsonb_build_object('name', p_display));
  end;
  perform fs_guest_session(v_id, p_session_hash, p_expires);
  perform fs_audit(p_outing, 'guest', v_id, 'guest.joined_new', 'participant', v_id, null,
                   jsonb_build_object('name', p_display));
  return jsonb_build_object('participant_id', v_id, 'version', fs_bump(p_outing));
end $$;

create function set_guest_progress(p_outing uuid, p_participant uuid, p_done boolean)
returns jsonb language plpgsql as $$
declare v outing;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'open', 'reopened');
  perform fs_require_participant(p_outing, p_participant);
  update participant set progress = case when p_done then 'done' else 'joined' end::participant_progress
   where id = p_participant;
  return jsonb_build_object('version', fs_bump(p_outing));
end $$;

-- Lost your session: ask the organizer to let you back in.
create function request_guest_access(p_outing uuid, p_participant uuid, p_nonce_hash text)
returns jsonb language plpgsql as $$
declare v outing; v_id uuid;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'open', 'reopened', 'finalized');
  perform fs_require_participant(p_outing, p_participant);
  -- one open request per person
  update access_request set status = 'expired', resolved_at = now()
   where participant_id = p_participant and status = 'pending';
  insert into access_request(outing_id, participant_id, nonce_hash)
  values (p_outing, p_participant, p_nonce_hash) returning id into v_id;
  perform fs_audit(p_outing, 'guest', p_participant, 'access.requested', 'access_request', v_id, null, null);
  return jsonb_build_object('request_id', v_id, 'version', fs_bump(p_outing));
end $$;

-- Organizer approves/denies. Approval signs out the name's other devices.
create function resolve_access_request(p_outing uuid, p_request uuid, p_approve boolean)
returns jsonb language plpgsql as $$
declare v outing; r access_request;
begin
  v := fs_lock_outing(p_outing);
  select * into r from access_request where id = p_request and outing_id = p_outing for update;
  if r.id is null then perform fs_fail('NOT_FOUND', jsonb_build_object('entity', 'access_request')); end if;
  if r.status <> 'pending' then perform fs_fail('ALREADY_CLOSED'); end if;
  update access_request set status = case when p_approve then 'approved' else 'denied' end::access_request_status,
                            resolved_at = now()
   where id = p_request;
  if p_approve then
    update participant_session set revoked_at = now()
     where participant_id = r.participant_id and revoked_at is null;
  end if;
  perform fs_audit(p_outing, 'organizer', null, case when p_approve then 'access.approved' else 'access.denied' end,
                   'access_request', p_request, null, jsonb_build_object('participant_id', r.participant_id));
  return jsonb_build_object('version', fs_bump(p_outing));
end $$;

-- The waiting device checks back; once approved it gets a session (one time).
create function redeem_guest_access(p_outing uuid, p_nonce_hash text, p_session_hash text, p_expires timestamptz)
returns jsonb language plpgsql as $$
declare v outing; r access_request;
begin
  v := fs_lock_outing(p_outing);
  select * into r from access_request where outing_id = p_outing and nonce_hash = p_nonce_hash for update;
  if r.id is null then return jsonb_build_object('status', 'unknown'); end if;
  if r.status <> 'approved' then return jsonb_build_object('status', r.status); end if;
  perform fs_guest_session(r.participant_id, p_session_hash, p_expires);
  update access_request set status = 'expired' where id = r.id; -- consumed
  perform fs_audit(p_outing, 'guest', r.participant_id, 'access.redeemed', 'access_request', r.id, null, null);
  return jsonb_build_object('status', 'redeemed', 'participant_id', r.participant_id, 'version', fs_bump(p_outing));
end $$;

-- ---------------------------------------------------------------- organizer: people
create function organizer_add_participant(
  p_outing uuid, p_first text, p_last text, p_nickname text, p_display text, p_name_key text, p_is_birthday boolean)
returns jsonb language plpgsql as $$
declare v outing; v_id uuid;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'open', 'reopened');
  begin
    insert into participant(outing_id, first_name, last_name, nickname, display_name, name_key,
                            is_birthday, is_contributor, source)
    values (p_outing, trim(p_first), trim(coalesce(p_last, '')), trim(coalesce(p_nickname, '')),
            p_display, p_name_key, p_is_birthday, not p_is_birthday, 'organizer_added')
    returning id into v_id;
  exception when unique_violation then
    perform fs_fail('DUPLICATE_NAME', jsonb_build_object('name', p_display));
  end;
  perform fs_audit(p_outing, 'organizer', null, 'participant.added', 'participant', v_id, null,
                   jsonb_build_object('name', p_display, 'is_birthday', p_is_birthday));
  return jsonb_build_object('participant_id', v_id, 'version', fs_bump(p_outing));
end $$;

-- Attendance / birthday / contributor flags, audited.
create function set_participant_flags(
  p_outing uuid, p_participant uuid, p_attended boolean, p_is_birthday boolean, p_is_contributor boolean)
returns jsonb language plpgsql as $$
declare v outing; p participant;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'open', 'reopened');
  select * into p from participant where id = p_participant and outing_id = p_outing for update;
  if p.id is null then perform fs_fail('NOT_FOUND', jsonb_build_object('entity', 'participant')); end if;
  if not p_attended and exists (
    select 1 from allocation_member m join allocation a on a.id = m.allocation_id
     where m.participant_id = p_participant and a.status in ('pending', 'rejected', 'confirmed', 'organizer_assigned')
  ) then
    perform fs_fail('HAS_ITEMS');
  end if;
  update participant
     set attended = p_attended, is_birthday = p_is_birthday,
         is_contributor = case when p_is_birthday then false else p_is_contributor end
   where id = p_participant;
  perform fs_audit(p_outing, 'organizer', null, 'participant.flags', 'participant', p_participant,
                   jsonb_build_object('attended', p.attended, 'is_birthday', p.is_birthday, 'is_contributor', p.is_contributor),
                   jsonb_build_object('attended', p_attended, 'is_birthday', p_is_birthday, 'is_contributor', p_is_contributor));
  return jsonb_build_object('version', fs_bump(p_outing));
end $$;

-- ---------------------------------------------------------------- finalization
-- The server computes obligations with the exact engine from outing_state at
-- p_expected_version; finalization succeeds only if nothing changed since.
-- p_obligations: [{participant_id, amount_minor, breakdown}]
create function finalize_outing(
  p_outing uuid, p_expected_version bigint, p_engine_version text, p_inputs_hash text,
  p_total_expected bigint, p_payload jsonb, p_obligations jsonb, p_rate_id uuid)
returns jsonb language plpgsql as $$
declare v outing; v_snapshot uuid; v_rev int;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'open', 'reopened');
  if v.version <> p_expected_version then
    perform fs_fail('STALE', jsonb_build_object('version', v.version));
  end if;
  perform fs_expire_stale(p_outing);
  if not exists (select 1 from receipt where outing_id = p_outing and status = 'confirmed') then
    perform fs_fail('RECEIPT_NOT_CONFIRMED');
  end if;
  if exists (select 1 from allocation where outing_id = p_outing and status in ('pending', 'rejected')) then
    perform fs_fail('OPEN_SHARES');
  end if;
  if exists (select 1 from allocation_member m join allocation a on a.id = m.allocation_id
              where a.outing_id = p_outing and a.status = 'organizer_assigned' and m.response = 'disputed') then
    perform fs_fail('DISPUTES');
  end if;
  if exists (select 1 from receipt_line rl join receipt r on r.id = rl.receipt_id
              where r.outing_id = p_outing and not rl.is_cake and rl.allocated_units <> rl.quantity) then
    perform fs_fail('UNCLAIMED');
  end if;
  if (select coalesce(sum((o->>'amount_minor')::bigint), 0) from jsonb_array_elements(p_obligations) o)
     <> p_total_expected then
    perform fs_fail('NOT_RECONCILED');
  end if;

  v_rev := v.current_revision + 1;
  insert into calculation_snapshot(outing_id, revision, engine_version, inputs_hash, rate_id, payload, total_expected_minor)
  values (p_outing, v_rev, p_engine_version, p_inputs_hash, p_rate_id, p_payload, p_total_expected)
  returning id into v_snapshot;
  insert into participant_obligation(snapshot_id, participant_id, amount_minor, breakdown)
  select v_snapshot, (o->>'participant_id')::uuid, (o->>'amount_minor')::bigint, o->'breakdown'
    from jsonb_array_elements(p_obligations) o;
  update finalization_revision set status = 'superseded' where outing_id = p_outing and status = 'active';
  insert into finalization_revision(outing_id, revision, snapshot_id) values (p_outing, v_rev, v_snapshot);
  update outing set status = 'finalized', current_revision = v_rev, finalized_at = now() where id = p_outing;
  perform fs_audit(p_outing, 'organizer', null, 'outing.finalized', 'calculation_snapshot', v_snapshot, null,
                   jsonb_build_object('revision', v_rev, 'total', p_total_expected));
  return jsonb_build_object('revision', v_rev, 'snapshot_id', v_snapshot, 'version', fs_bump(p_outing));
end $$;

-- Reopen for corrections. Previous snapshot and all payments are kept.
create function reopen_outing(p_outing uuid, p_reason text)
returns jsonb language plpgsql as $$
declare v outing;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'finalized');
  if p_reason is null or length(trim(p_reason)) < 3 then perform fs_fail('REASON_REQUIRED'); end if;
  update finalization_revision set reopened_at = now(), reopen_reason = trim(p_reason)
   where outing_id = p_outing and status = 'active';
  update outing set status = 'reopened' where id = p_outing;
  perform fs_audit(p_outing, 'organizer', null, 'outing.reopened', 'outing', p_outing, null,
                   jsonb_build_object('reason', p_reason));
  return jsonb_build_object('version', fs_bump(p_outing));
end $$;

-- ---------------------------------------------------------------- payments
create function record_payment(
  p_outing uuid, p_participant uuid, p_amount bigint, p_currency currency_code,
  p_amount_accounting bigint, p_rate_id uuid, p_method payment_method, p_note text)
returns jsonb language plpgsql as $$
declare v outing; v_id uuid;
begin
  v := fs_lock_outing(p_outing);
  perform fs_require_status(v, 'finalized', 'reopened');
  if not exists (select 1 from participant where id = p_participant and outing_id = p_outing) then
    perform fs_fail('NOT_FOUND', jsonb_build_object('entity', 'participant'));
  end if;
  if p_amount is null or p_amount <= 0 or p_amount_accounting is null or p_amount_accounting <= 0 then
    perform fs_fail('INVALID_AMOUNT');
  end if;
  insert into payment(outing_id, participant_id, amount_minor, currency, amount_accounting_minor, rate_id, method, note)
  values (p_outing, p_participant, p_amount, p_currency, p_amount_accounting, p_rate_id, p_method, coalesce(p_note, ''))
  returning id into v_id;
  perform fs_audit(p_outing, 'organizer', null, 'payment.recorded', 'payment', v_id, null,
                   jsonb_build_object('participant_id', p_participant, 'amount', p_amount, 'currency', p_currency));
  return jsonb_build_object('payment_id', v_id, 'version', fs_bump(p_outing));
end $$;

create function void_payment(p_outing uuid, p_payment uuid, p_reason text)
returns jsonb language plpgsql as $$
declare v outing; p payment;
begin
  v := fs_lock_outing(p_outing);
  if p_reason is null or length(trim(p_reason)) < 3 then perform fs_fail('REASON_REQUIRED'); end if;
  select * into p from payment where id = p_payment and outing_id = p_outing for update;
  if p.id is null then perform fs_fail('NOT_FOUND', jsonb_build_object('entity', 'payment')); end if;
  if p.voided_at is not null then perform fs_fail('ALREADY_CLOSED'); end if;
  update payment set voided_at = now(), void_reason = trim(p_reason) where id = p_payment;
  perform fs_audit(p_outing, 'organizer', null, 'payment.voided', 'payment', p_payment, null,
                   jsonb_build_object('reason', p_reason));
  return jsonb_build_object('version', fs_bump(p_outing));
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
