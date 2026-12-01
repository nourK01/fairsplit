-- Transactional claim / share logic (plan §G, §H).
--
-- Concurrency model: every write function first takes a row lock on its
-- outing (FOR NO KEY UPDATE), so all writes to one outing run one at a
-- time. With at most ~15 people per outing this costs nothing noticeable,
-- and it rules out lost updates, double allocation and lock-order deadlocks.
-- receipt_line CHECK constraints are a second, independent safety net.
--
-- Errors are raised as SQLSTATE P0001 with message 'FS_<CODE>' and a JSON
-- detail; the server maps them to friendly messages.
--
-- Callers: only the server (service_role), after it has authenticated the
-- session and derived p_participant from it. Never callable by anon.

-- ---------------------------------------------------------------- helpers
create function fs_fail(p_code text, p_detail jsonb default '{}'::jsonb)
returns void language plpgsql as $$
begin
  raise exception using errcode = 'P0001', message = 'FS_' || p_code, detail = p_detail::text;
end $$;

create function fs_lock_outing(p_outing uuid)
returns outing language plpgsql as $$
declare v outing;
begin
  select * into v from outing where id = p_outing for no key update;
  if not found then perform fs_fail('NOT_FOUND', jsonb_build_object('entity', 'outing')); end if;
  return v;
end $$;

create function fs_require_open(p_outing outing)
returns void language plpgsql as $$
begin
  if p_outing.status not in ('open', 'reopened') then
    perform fs_fail('OUTING_NOT_OPEN', jsonb_build_object('status', p_outing.status));
  end if;
end $$;

create function fs_idem_lookup(p_outing uuid, p_key text)
returns jsonb language sql stable as $$
  select response from idempotency_key where outing_id = p_outing and key = p_key
$$;

create function fs_idem_store(p_outing uuid, p_key text, p_actor text, p_response jsonb)
returns void language plpgsql as $$
begin
  if p_key is not null then
    insert into idempotency_key(outing_id, key, actor, response)
    values (p_outing, p_key, p_actor, p_response);
  end if;
end $$;

create function fs_bump(p_outing uuid)
returns bigint language sql as $$
  update outing set version = version + 1, updated_at = now()
  where id = p_outing returning version
$$;

create function fs_audit(
  p_outing uuid, p_actor actor_type, p_actor_id uuid, p_action text,
  p_entity text, p_entity_id uuid, p_before jsonb, p_after jsonb)
returns void language sql as $$
  insert into audit_event(outing_id, actor_type, actor_id, action, entity, entity_id, before, after)
  values (p_outing, p_actor, p_actor_id, p_action, p_entity, p_entity_id, p_before, p_after)
$$;

create function fs_require_participant(p_outing uuid, p_participant uuid)
returns void language plpgsql as $$
begin
  if not exists (
    select 1 from participant where id = p_participant and outing_id = p_outing and attended
  ) then
    perform fs_fail('NOT_PARTICIPANT');
  end if;
end $$;

-- Validate a member list: distinct, attending people of this outing.
create function fs_validate_members(p_outing uuid, p_members uuid[], p_min int)
returns void language plpgsql as $$
declare n int := coalesce(array_length(p_members, 1), 0);
begin
  if n < p_min or n > 30
     or n <> (select count(distinct m) from unnest(p_members) m)
     or n <> (select count(*) from participant
              where outing_id = p_outing and attended and id = any(p_members)) then
    perform fs_fail('INVALID_MEMBERS');
  end if;
end $$;

-- Lock a claimable line of this outing's confirmed receipt.
create function fs_lock_line(p_outing uuid, p_line uuid)
returns receipt_line language plpgsql as $$
declare v receipt_line; v_status receipt_status;
begin
  select rl.* into v
    from receipt_line rl join receipt r on r.id = rl.receipt_id
   where rl.id = p_line and r.outing_id = p_outing
     for update of rl;
  if v.id is null then perform fs_fail('NOT_FOUND', jsonb_build_object('entity', 'line')); end if;
  select r.status into v_status from receipt r where r.id = v.receipt_id;
  if v_status <> 'confirmed' then perform fs_fail('RECEIPT_NOT_CONFIRMED'); end if;
  if v.is_cake then perform fs_fail('CAKE_LINE'); end if;
  return v;
end $$;

create function fs_available(p_line receipt_line)
returns int language sql immutable as $$
  select p_line.quantity - p_line.reserved_units - p_line.allocated_units
$$;

-- Return an allocation's reserved units to the line and close it.
create function fs_release(p_alloc allocation, p_status allocation_status)
returns void language plpgsql as $$
begin
  update receipt_line
     set reserved_units = reserved_units - p_alloc.reserved_units, version = version + 1
   where id = p_alloc.line_id;
  update allocation
     set status = p_status, reserved_units = 0, resolved_at = now(), version = version + 1
   where id = p_alloc.id;
end $$;

-- Every member accepted: reserved → allocated (atomically swapping out the
-- share this one supersedes, if any).
create function fs_confirm_share(p_alloc allocation)
returns void language plpgsql as $$
declare
  v_old allocation;
  v_line receipt_line;
  v_old_units int := 0;
  v_need int;
begin
  select * into v_line from receipt_line where id = p_alloc.line_id for update;
  if p_alloc.supersedes_id is not null then
    select * into v_old from allocation where id = p_alloc.supersedes_id for update;
    if v_old.status = 'confirmed' then
      v_old_units := v_old.units;
      update allocation set status = 'canceled', resolved_at = now(), version = version + 1
       where id = v_old.id;
    end if;
  end if;
  -- units still needed beyond what this allocation reserved and what it replaces
  v_need := p_alloc.units - p_alloc.reserved_units - v_old_units;
  if v_need > 0 and v_need > fs_available(v_line) then
    perform fs_fail('SOLD_OUT', jsonb_build_object('available', fs_available(v_line)));
  end if;
  update receipt_line
     set reserved_units  = reserved_units - p_alloc.reserved_units,
         allocated_units = allocated_units + p_alloc.units - v_old_units,
         version = version + 1
   where id = p_alloc.line_id;
  update allocation
     set status = 'confirmed', reserved_units = 0, resolved_at = now(), version = version + 1
   where id = p_alloc.id;
end $$;

-- Lazily expire pending shares (24 h) and declined shares left uncorrected (15 min).
create function fs_expire_stale(p_outing uuid)
returns int language plpgsql as $$
declare a allocation; n int := 0;
begin
  for a in
    select * from allocation
     where outing_id = p_outing
       and ((status = 'pending' and expires_at < now())
         or (status = 'rejected' and hold_until < now()))
     for update
  loop
    perform fs_release(a, case when a.status = 'pending'
                               then 'expired'::allocation_status
                               else 'canceled'::allocation_status end);
    perform fs_audit(p_outing, 'system', null, 'allocation.expired', 'allocation', a.id,
                     jsonb_build_object('status', a.status), null);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------- guest actions

-- The −/+ stepper: change this person's solo claim on a line by p_delta.
create function claim_units(
  p_outing uuid, p_participant uuid, p_line uuid, p_delta int, p_idem text)
returns jsonb language plpgsql as $$
declare
  v_outing outing;
  v_line receipt_line;
  v_alloc allocation;
  v_new int;
  v_avail int;
  v_resp jsonb;
begin
  v_outing := fs_lock_outing(p_outing);
  v_resp := fs_idem_lookup(p_outing, p_idem);
  if v_resp is not null then return v_resp; end if;
  perform fs_require_open(v_outing);
  perform fs_expire_stale(p_outing);
  perform fs_require_participant(p_outing, p_participant);
  if p_delta is null or p_delta = 0 or abs(p_delta) > 20 then
    perform fs_fail('INVALID_DELTA');
  end if;

  v_line := fs_lock_line(p_outing, p_line);
  select * into v_alloc from allocation
   where line_id = p_line and initiator_id = p_participant
     and kind = 'solo' and status = 'confirmed'
   for update;

  v_new := coalesce(v_alloc.units, 0) + p_delta;
  if v_new < 0 then perform fs_fail('NEGATIVE_UNITS'); end if;
  v_avail := fs_available(v_line);
  if p_delta > v_avail then
    perform fs_fail('SOLD_OUT', jsonb_build_object('available', v_avail));
  end if;

  if v_alloc.id is null then
    insert into allocation(outing_id, line_id, units, kind, source, status, initiator_id)
    values (p_outing, p_line, v_new, 'solo', 'guest', 'confirmed', p_participant)
    returning * into v_alloc;
    insert into allocation_member(allocation_id, participant_id, response, responded_at)
    values (v_alloc.id, p_participant, 'accepted', now());
  elsif v_new = 0 then
    update allocation set status = 'canceled', resolved_at = now(), version = version + 1
     where id = v_alloc.id;
  else
    update allocation set units = v_new, version = version + 1 where id = v_alloc.id;
  end if;

  update receipt_line
     set allocated_units = allocated_units + p_delta, version = version + 1
   where id = p_line;

  perform fs_audit(p_outing, 'guest', p_participant, 'claim.changed', 'allocation', v_alloc.id,
                   jsonb_build_object('units', v_new - p_delta), jsonb_build_object('units', v_new));
  v_resp := jsonb_build_object(
    'allocation_id', v_alloc.id, 'units', v_new,
    'available', v_avail - p_delta, 'version', fs_bump(p_outing));
  perform fs_idem_store(p_outing, p_idem, 'guest:' || p_participant, v_resp);
  return v_resp;
end $$;

-- Propose a shared allocation; the initiator auto-accepts, everyone else must confirm.
-- With p_supersedes, proposes a change to an existing confirmed share; the old
-- share stays in force until the new one is fully confirmed.
create function create_share(
  p_outing uuid, p_initiator uuid, p_line uuid, p_units int, p_members uuid[],
  p_idem text, p_supersedes uuid default null)
returns jsonb language plpgsql as $$
declare
  v_outing outing;
  v_line receipt_line;
  v_old allocation;
  v_extra int;
  v_alloc allocation;
  v_resp jsonb;
begin
  v_outing := fs_lock_outing(p_outing);
  v_resp := fs_idem_lookup(p_outing, p_idem);
  if v_resp is not null then return v_resp; end if;
  perform fs_require_open(v_outing);
  perform fs_expire_stale(p_outing);
  perform fs_require_participant(p_outing, p_initiator);
  perform fs_validate_members(p_outing, p_members, 2);
  if not (p_initiator = any(p_members)) then perform fs_fail('INITIATOR_NOT_MEMBER'); end if;
  if p_units is null or p_units < 1 or p_units > 50 then perform fs_fail('INVALID_UNITS'); end if;

  v_line := fs_lock_line(p_outing, p_line);

  v_extra := p_units;
  if p_supersedes is not null then
    select * into v_old from allocation
     where id = p_supersedes and outing_id = p_outing and line_id = p_line
       and kind = 'shared' and status = 'confirmed'
     for update;
    if v_old.id is null
       or not exists (select 1 from allocation_member
                      where allocation_id = v_old.id and participant_id = p_initiator) then
      perform fs_fail('BAD_SUPERSEDE');
    end if;
    v_extra := greatest(p_units - v_old.units, 0);
  end if;

  if v_extra > fs_available(v_line) then
    perform fs_fail('SOLD_OUT', jsonb_build_object('available', fs_available(v_line)));
  end if;

  begin
    insert into allocation(outing_id, line_id, units, reserved_units, kind, source, status,
                           initiator_id, supersedes_id, expires_at)
    values (p_outing, p_line, p_units, v_extra, 'shared', 'guest', 'pending',
            p_initiator, p_supersedes, now() + interval '24 hours')
    returning * into v_alloc;
  exception when unique_violation then
    perform fs_fail('CHANGE_ALREADY_PROPOSED');
  end;

  insert into allocation_member(allocation_id, participant_id, response, responded_at)
  select v_alloc.id, m,
         case when m = p_initiator then 'accepted'::member_response else 'pending'::member_response end,
         case when m = p_initiator then now() end
    from unnest(p_members) m;

  update receipt_line
     set reserved_units = reserved_units + v_extra, version = version + 1
   where id = p_line;

  perform fs_audit(p_outing, 'guest', p_initiator, 'share.proposed', 'allocation', v_alloc.id, null,
                   jsonb_build_object('units', p_units, 'members', to_jsonb(p_members),
                                      'supersedes', p_supersedes));
  v_resp := jsonb_build_object('allocation_id', v_alloc.id, 'status', 'pending',
                               'version', fs_bump(p_outing));
  perform fs_idem_store(p_outing, p_idem, 'guest:' || p_initiator, v_resp);
  return v_resp;
end $$;

-- A member answers a share request.
create function respond_share(
  p_outing uuid, p_participant uuid, p_allocation uuid, p_accept boolean, p_idem text)
returns jsonb language plpgsql as $$
declare
  v_outing outing;
  v_alloc allocation;
  v_member allocation_member;
  v_status allocation_status;
  v_resp jsonb;
begin
  v_outing := fs_lock_outing(p_outing);
  v_resp := fs_idem_lookup(p_outing, p_idem);
  if v_resp is not null then return v_resp; end if;
  perform fs_require_open(v_outing);
  perform fs_expire_stale(p_outing);

  select * into v_alloc from allocation
   where id = p_allocation and outing_id = p_outing for update;
  if v_alloc.id is null then perform fs_fail('NOT_FOUND', jsonb_build_object('entity', 'allocation')); end if;
  select * into v_member from allocation_member
   where allocation_id = p_allocation and participant_id = p_participant for update;
  if v_member.allocation_id is null then perform fs_fail('NOT_MEMBER'); end if;
  if v_alloc.status <> 'pending' then
    perform fs_fail('NOT_PENDING', jsonb_build_object('status', v_alloc.status));
  end if;
  if v_member.response <> 'pending' then perform fs_fail('ALREADY_RESPONDED'); end if;

  if p_accept then
    update allocation_member set response = 'accepted', responded_at = now()
     where allocation_id = p_allocation and participant_id = p_participant;
    if not exists (select 1 from allocation_member
                   where allocation_id = p_allocation and response = 'pending') then
      perform fs_confirm_share(v_alloc);
      v_status := 'confirmed';
    else
      v_status := 'pending';
    end if;
  else
    update allocation_member set response = 'declined', responded_at = now()
     where allocation_id = p_allocation and participant_id = p_participant;
    update allocation
       set status = 'rejected', hold_until = now() + interval '15 minutes', version = version + 1
     where id = p_allocation;
    v_status := 'rejected';
  end if;

  perform fs_audit(p_outing, 'guest', p_participant,
                   case when p_accept then 'share.accepted' else 'share.declined' end,
                   'allocation', p_allocation, null, jsonb_build_object('status', v_status));
  v_resp := jsonb_build_object('allocation_id', p_allocation, 'status', v_status,
                               'version', fs_bump(p_outing));
  perform fs_idem_store(p_outing, p_idem, 'guest:' || p_participant, v_resp);
  return v_resp;
end $$;

-- The initiator withdraws a pending or declined share request.
create function cancel_share(
  p_outing uuid, p_participant uuid, p_allocation uuid, p_idem text)
returns jsonb language plpgsql as $$
declare v_outing outing; v_alloc allocation; v_resp jsonb;
begin
  v_outing := fs_lock_outing(p_outing);
  v_resp := fs_idem_lookup(p_outing, p_idem);
  if v_resp is not null then return v_resp; end if;
  perform fs_require_open(v_outing);
  perform fs_expire_stale(p_outing);

  select * into v_alloc from allocation
   where id = p_allocation and outing_id = p_outing for update;
  if v_alloc.id is null then perform fs_fail('NOT_FOUND', jsonb_build_object('entity', 'allocation')); end if;
  if v_alloc.initiator_id is distinct from p_participant then perform fs_fail('NOT_INITIATOR'); end if;
  if v_alloc.status not in ('pending', 'rejected') then
    perform fs_fail('NOT_PENDING', jsonb_build_object('status', v_alloc.status));
  end if;

  perform fs_release(v_alloc, 'canceled');
  perform fs_audit(p_outing, 'guest', p_participant, 'share.canceled', 'allocation', p_allocation,
                   jsonb_build_object('status', v_alloc.status), null);
  v_resp := jsonb_build_object('allocation_id', p_allocation, 'status', 'canceled',
                               'version', fs_bump(p_outing));
  perform fs_idem_store(p_outing, p_idem, 'guest:' || p_participant, v_resp);
  return v_resp;
end $$;

-- A member responds to an allocation the organizer assigned to them.
create function acknowledge_assignment(
  p_outing uuid, p_participant uuid, p_allocation uuid, p_agree boolean, p_idem text)
returns jsonb language plpgsql as $$
declare v_outing outing; v_alloc allocation; v_resp jsonb; v_response member_response;
begin
  v_outing := fs_lock_outing(p_outing);
  v_resp := fs_idem_lookup(p_outing, p_idem);
  if v_resp is not null then return v_resp; end if;
  perform fs_require_open(v_outing);

  select * into v_alloc from allocation
   where id = p_allocation and outing_id = p_outing and status = 'organizer_assigned';
  if v_alloc.id is null then perform fs_fail('NOT_FOUND', jsonb_build_object('entity', 'allocation')); end if;
  v_response := case when p_agree then 'acknowledged'::member_response
                     else 'disputed'::member_response end;
  update allocation_member set response = v_response, responded_at = now()
   where allocation_id = p_allocation and participant_id = p_participant;
  if not found then perform fs_fail('NOT_MEMBER'); end if;

  perform fs_audit(p_outing, 'guest', p_participant, 'assignment.' || v_response::text,
                   'allocation', p_allocation, null, null);
  v_resp := jsonb_build_object('allocation_id', p_allocation, 'response', v_response,
                               'version', fs_bump(p_outing));
  perform fs_idem_store(p_outing, p_idem, 'guest:' || p_participant, v_resp);
  return v_resp;
end $$;

-- ---------------------------------------------------------------- organizer actions

-- Assign units to one or more people (e.g. someone without a phone).
-- Labeled organizer_assigned; never recorded as guest-confirmed.
create function organizer_assign(
  p_outing uuid, p_line uuid, p_units int, p_members uuid[], p_idem text)
returns jsonb language plpgsql as $$
declare v_outing outing; v_line receipt_line; v_alloc allocation; v_resp jsonb;
begin
  v_outing := fs_lock_outing(p_outing);
  v_resp := fs_idem_lookup(p_outing, p_idem);
  if v_resp is not null then return v_resp; end if;
  perform fs_require_open(v_outing);
  perform fs_expire_stale(p_outing);
  perform fs_validate_members(p_outing, p_members, 1);
  if p_units is null or p_units < 1 or p_units > 50 then perform fs_fail('INVALID_UNITS'); end if;

  v_line := fs_lock_line(p_outing, p_line);
  if p_units > fs_available(v_line) then
    perform fs_fail('SOLD_OUT', jsonb_build_object('available', fs_available(v_line)));
  end if;

  insert into allocation(outing_id, line_id, units, kind, source, status)
  values (p_outing, p_line, p_units,
          case when array_length(p_members, 1) = 1 then 'solo'::allocation_kind
               else 'shared'::allocation_kind end,
          'organizer', 'organizer_assigned')
  returning * into v_alloc;
  insert into allocation_member(allocation_id, participant_id, response)
  select v_alloc.id, m, 'assigned' from unnest(p_members) m;

  update receipt_line
     set allocated_units = allocated_units + p_units, version = version + 1
   where id = p_line;

  perform fs_audit(p_outing, 'organizer', null, 'assignment.created', 'allocation', v_alloc.id, null,
                   jsonb_build_object('units', p_units, 'members', to_jsonb(p_members)));
  v_resp := jsonb_build_object('allocation_id', v_alloc.id, 'status', 'organizer_assigned',
                               'version', fs_bump(p_outing));
  perform fs_idem_store(p_outing, p_idem, 'organizer', v_resp);
  return v_resp;
end $$;

-- Organizer override: cancel any open allocation, with a required reason.
create function organizer_release(
  p_outing uuid, p_allocation uuid, p_reason text, p_idem text)
returns jsonb language plpgsql as $$
declare v_outing outing; v_alloc allocation; v_child allocation; v_resp jsonb;
begin
  v_outing := fs_lock_outing(p_outing);
  v_resp := fs_idem_lookup(p_outing, p_idem);
  if v_resp is not null then return v_resp; end if;
  perform fs_require_open(v_outing);
  perform fs_expire_stale(p_outing);
  if p_reason is null or length(trim(p_reason)) < 3 then perform fs_fail('REASON_REQUIRED'); end if;

  select * into v_alloc from allocation
   where id = p_allocation and outing_id = p_outing for update;
  if v_alloc.id is null then perform fs_fail('NOT_FOUND', jsonb_build_object('entity', 'allocation')); end if;
  perform 1 from receipt_line where id = v_alloc.line_id for update;

  if v_alloc.status in ('pending', 'rejected') then
    perform fs_release(v_alloc, 'canceled');
  elsif v_alloc.status in ('confirmed', 'organizer_assigned') then
    -- close any open change proposal for this share first
    for v_child in
      select * from allocation
       where supersedes_id = p_allocation and status in ('pending', 'rejected') for update
    loop
      perform fs_release(v_child, 'canceled');
    end loop;
    update receipt_line
       set allocated_units = allocated_units - v_alloc.units, version = version + 1
     where id = v_alloc.line_id;
    update allocation set status = 'canceled', resolved_at = now(), version = version + 1
     where id = p_allocation;
  else
    perform fs_fail('ALREADY_CLOSED', jsonb_build_object('status', v_alloc.status));
  end if;

  perform fs_audit(p_outing, 'organizer', null, 'allocation.released', 'allocation', p_allocation,
                   jsonb_build_object('status', v_alloc.status, 'units', v_alloc.units),
                   jsonb_build_object('reason', p_reason));
  v_resp := jsonb_build_object('allocation_id', p_allocation, 'status', 'canceled',
                               'version', fs_bump(p_outing));
  perform fs_idem_store(p_outing, p_idem, 'organizer', v_resp);
  return v_resp;
end $$;

-- ---------------------------------------------------------------- maintenance

-- Run before reads/finalization so stale reservations don't linger.
create function expire_stale_allocations(p_outing uuid)
returns int language plpgsql as $$
declare n int;
begin
  perform fs_lock_outing(p_outing);
  n := fs_expire_stale(p_outing);
  if n > 0 then perform fs_bump(p_outing); end if;
  return n;
end $$;

-- Recompute line counters from allocations; any returned row is a bug.
create function line_invariant_violations(p_outing uuid)
returns table(line_id uuid, quantity int, reserved_units int, expected_reserved int,
              allocated_units int, expected_allocated int)
language sql stable as $$
  select rl.id, rl.quantity, rl.reserved_units, coalesce(x.res, 0)::int,
         rl.allocated_units, coalesce(x.alloc, 0)::int
    from receipt_line rl
    join receipt r on r.id = rl.receipt_id and r.outing_id = p_outing
    left join lateral (
      select sum(a.reserved_units) filter (where a.status in ('pending', 'rejected')) as res,
             sum(a.units) filter (where a.status in ('confirmed', 'organizer_assigned')) as alloc
        from allocation a where a.line_id = rl.id
    ) x on true
   where rl.reserved_units <> coalesce(x.res, 0)
      or rl.allocated_units <> coalesce(x.alloc, 0)
$$;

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
