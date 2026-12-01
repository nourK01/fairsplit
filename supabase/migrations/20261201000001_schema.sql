-- FairSplit schema (plan §L).
-- Access model: RLS is enabled on every table with NO policies, so the
-- public anon/authenticated roles can read or write nothing. Only the
-- server (service_role) touches the database, and all multi-row changes go
-- through the functions in the next migration.

-- ---------------------------------------------------------------- enums
create type outing_status as enum ('draft', 'open', 'finalized', 'reopened', 'archived');
create type currency_code as enum ('USD', 'LBP');
create type cake_source as enum ('separate', 'receipt_line', 'none');
create type participant_source as enum ('prefilled', 'self_joined', 'organizer_added');
create type participant_progress as enum ('invited', 'joined', 'done');
create type access_request_status as enum ('pending', 'approved', 'denied', 'expired');
create type receipt_status as enum ('draft', 'confirmed');
create type line_category as enum ('food', 'drink', 'shisha', 'dessert', 'other');
create type adjustment_kind as enum ('tax', 'service_charge', 'discount', 'printed_tip', 'other');
create type adjustment_treatment as enum ('additive', 'included_in_prices');
create type adjustment_scope as enum ('receipt', 'line');
create type allocation_rule as enum ('proportional', 'equal', 'manual');
create type allocation_kind as enum ('solo', 'shared');
create type allocation_source as enum ('guest', 'organizer');
create type allocation_status as enum
  ('pending', 'confirmed', 'rejected', 'canceled', 'expired', 'organizer_assigned');
create type member_response as enum
  ('pending', 'accepted', 'declined', 'assigned', 'acknowledged', 'disputed');
create type revision_status as enum ('active', 'superseded');
create type payment_method as enum ('cash', 'transfer', 'other');
create type actor_type as enum ('organizer', 'guest', 'system');

-- ---------------------------------------------------------------- outing
create table outing (
  id                  uuid primary key default gen_random_uuid(),
  public_slug         text not null unique check (length(public_slug) >= 20),
  admin_key_hash      text not null,
  title               text not null check (length(title) between 1 and 120),
  celebration_date    date not null,
  place_name          text not null default '' check (length(place_name) <= 120),
  expected_attendees  int  not null check (expected_attendees between 1 and 100),
  status              outing_status not null default 'draft',
  accounting_currency currency_code not null default 'USD',
  display_currency    currency_code,
  tip_rate_bp         int  not null default 1000 check (tip_rate_bp between 0 and 10000),
  cake_amount_minor   bigint not null default 0 check (cake_amount_minor >= 0),
  cake_currency       currency_code not null default 'USD',
  cake_source         cake_source not null default 'separate',
  lbp_payment_unit    bigint not null default 1000 check (lbp_payment_unit >= 1),
  current_revision    int  not null default 0,
  version             bigint not null default 0,
  notes               text not null default '' check (length(notes) <= 1000),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  finalized_at        timestamptz
);

create table organizer_credential (
  outing_id          uuid primary key references outing(id) on delete cascade,
  pin_hash           text not null,
  recovery_code_hash text not null,
  failed_attempts    int  not null default 0,
  locked_until       timestamptz,
  pin_updated_at     timestamptz not null default now()
);

create table organizer_session (
  id           uuid primary key default gen_random_uuid(),
  outing_id    uuid not null references outing(id) on delete cascade,
  token_hash   text not null unique,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null,
  revoked_at   timestamptz
);
create index organizer_session_outing_idx on organizer_session(outing_id);

-- ---------------------------------------------------------------- people
create table participant (
  id             uuid primary key default gen_random_uuid(),
  outing_id      uuid not null references outing(id) on delete cascade,
  first_name     text not null check (length(first_name) between 1 and 60),
  last_name      text not null default '' check (length(last_name) <= 60),
  nickname       text not null default '' check (length(nickname) <= 40),
  display_name   text not null,
  -- normalized "first last" (case-folded, diacritics/alef forms unified by the app)
  name_key       text not null,
  is_birthday    boolean not null default false,
  is_contributor boolean not null default true,
  attended       boolean not null default true,
  source         participant_source not null,
  progress       participant_progress not null default 'invited',
  joined_at      timestamptz,
  created_at     timestamptz not null default now(),
  -- a birthday guest never contributes to their own celebration
  check (not (is_birthday and is_contributor)),
  -- identical names must be told apart by a nickname
  unique (outing_id, name_key, nickname)
);
create index participant_outing_idx on participant(outing_id);

create table participant_session (
  id             uuid primary key default gen_random_uuid(),
  participant_id uuid not null references participant(id) on delete cascade,
  token_hash     text not null unique,
  created_at     timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  expires_at     timestamptz not null,
  revoked_at     timestamptz
);
create index participant_session_participant_idx on participant_session(participant_id);

create table access_request (
  id             uuid primary key default gen_random_uuid(),
  outing_id      uuid not null references outing(id) on delete cascade,
  participant_id uuid not null references participant(id) on delete cascade,
  nonce_hash     text not null unique,
  status         access_request_status not null default 'pending',
  created_at     timestamptz not null default now(),
  resolved_at    timestamptz
);
create index access_request_outing_idx on access_request(outing_id, status);

-- ---------------------------------------------------------------- currency
-- 1 USD = rate LBP. Typed and confirmed by the organizer; never fetched.
create table exchange_rate (
  id            uuid primary key default gen_random_uuid(),
  outing_id     uuid not null references outing(id) on delete cascade,
  rate          numeric(18, 6) not null check (rate > 0),
  confirmed_at  timestamptz not null default now(),
  superseded_at timestamptz
);
create unique index exchange_rate_one_active
  on exchange_rate(outing_id) where superseded_at is null;

-- ---------------------------------------------------------------- receipt
create table receipt (
  id                  uuid primary key default gen_random_uuid(),
  outing_id           uuid not null unique references outing(id) on delete cascade,
  status              receipt_status not null default 'draft',
  printed_total_minor bigint,
  printed_currency    currency_code,
  ocr_provider        text,
  ocr_raw             jsonb,
  confirmed_at        timestamptz,
  version             bigint not null default 0
);

create table receipt_image (
  id           uuid primary key default gen_random_uuid(),
  receipt_id   uuid not null references receipt(id) on delete cascade,
  storage_path text not null,
  mime         text not null,
  bytes        int  not null check (bytes > 0),
  sha256       text not null,
  created_at   timestamptz not null default now(),
  delete_after timestamptz
);

create table receipt_line (
  id                    uuid primary key default gen_random_uuid(),
  receipt_id            uuid not null references receipt(id) on delete cascade,
  position              int  not null,
  name                  text not null check (length(name) between 1 and 120),
  category              line_category not null default 'other',
  quantity              int  not null check (quantity > 0),
  orig_currency         currency_code not null,
  orig_unit_minor       bigint,
  orig_line_total_minor bigint not null check (orig_line_total_minor >= 0),
  -- authoritative total in the outing's accounting currency
  line_total_minor      bigint not null check (line_total_minor >= 0),
  -- exact conversion residue numerator/denominator, kept for transparency
  conversion_residue    text,
  is_cake               boolean not null default false,
  ocr_text              text,
  ocr_confidence        real,
  reserved_units        int not null default 0,
  allocated_units       int not null default 0,
  version               bigint not null default 0,
  -- quantity invariant (plan §H.1): available = quantity − reserved − allocated ≥ 0
  constraint receipt_line_units_invariant check (
    reserved_units >= 0 and allocated_units >= 0
    and reserved_units + allocated_units <= quantity
  ),
  constraint receipt_line_cake_unclaimable check (
    not is_cake or (reserved_units = 0 and allocated_units = 0)
  )
);
create index receipt_line_receipt_idx on receipt_line(receipt_id, position);

create table receipt_adjustment (
  id           uuid primary key default gen_random_uuid(),
  receipt_id   uuid not null references receipt(id) on delete cascade,
  position     int not null default 0,
  kind         adjustment_kind not null,
  label        text not null check (length(label) between 1 and 80),
  amount_minor bigint not null,
  treatment    adjustment_treatment not null default 'additive',
  scope        adjustment_scope not null default 'receipt',
  line_id      uuid references receipt_line(id) on delete cascade,
  rule         allocation_rule not null default 'proportional',
  check ((scope = 'line') = (line_id is not null)),
  check (kind <> 'discount' or amount_minor <= 0)
);

create table adjustment_manual_share (
  adjustment_id  uuid not null references receipt_adjustment(id) on delete cascade,
  participant_id uuid not null references participant(id) on delete cascade,
  amount_minor   bigint not null,
  primary key (adjustment_id, participant_id)
);

-- ---------------------------------------------------------------- allocations
-- One model for solo claims, shared items and reservations (plan §G.1).
create table allocation (
  id             uuid primary key default gen_random_uuid(),
  outing_id      uuid not null references outing(id) on delete cascade,
  line_id        uuid not null references receipt_line(id) on delete cascade,
  units          int  not null check (units > 0),
  -- units this allocation currently holds in receipt_line.reserved_units
  reserved_units int  not null default 0 check (reserved_units >= 0),
  kind           allocation_kind not null,
  source         allocation_source not null,
  status         allocation_status not null,
  initiator_id   uuid references participant(id) on delete set null,
  supersedes_id  uuid references allocation(id),
  hold_until     timestamptz,
  expires_at     timestamptz,
  version        bigint not null default 0,
  created_at     timestamptz not null default now(),
  resolved_at    timestamptz,
  check (source = 'organizer' or initiator_id is not null),
  check ((status in ('pending', 'rejected')) or reserved_units = 0)
);
create index allocation_line_status_idx on allocation(line_id, status);
create index allocation_outing_status_idx on allocation(outing_id, status);
-- one active solo claim per person per line (the −/+ stepper edits it)
create unique index allocation_one_solo_claim
  on allocation(line_id, initiator_id)
  where kind = 'solo' and status = 'confirmed';
-- at most one open change proposal per confirmed share
create unique index allocation_one_open_proposal
  on allocation(supersedes_id)
  where supersedes_id is not null and status in ('pending', 'rejected');

create table allocation_member (
  allocation_id  uuid not null references allocation(id) on delete cascade,
  participant_id uuid not null references participant(id) on delete cascade,
  response       member_response not null,
  responded_at   timestamptz,
  primary key (allocation_id, participant_id)
);
create index allocation_member_participant_idx on allocation_member(participant_id);

-- ---------------------------------------------------------------- finalization
create table calculation_snapshot (
  id                   uuid primary key default gen_random_uuid(),
  outing_id            uuid not null references outing(id) on delete cascade,
  revision             int  not null,
  engine_version       text not null,
  inputs_hash          text not null,
  rate_id              uuid references exchange_rate(id),
  payload              jsonb not null,
  total_expected_minor bigint not null,
  created_at           timestamptz not null default now(),
  unique (outing_id, revision)
);

create table participant_obligation (
  snapshot_id    uuid not null references calculation_snapshot(id) on delete cascade,
  participant_id uuid not null references participant(id) on delete cascade,
  amount_minor   bigint not null check (amount_minor >= 0),
  breakdown      jsonb not null,
  primary key (snapshot_id, participant_id)
);

create table finalization_revision (
  id            uuid primary key default gen_random_uuid(),
  outing_id     uuid not null references outing(id) on delete cascade,
  revision      int  not null,
  status        revision_status not null default 'active',
  snapshot_id   uuid not null references calculation_snapshot(id),
  finalized_at  timestamptz not null default now(),
  reopened_at   timestamptz,
  reopen_reason text,
  unique (outing_id, revision)
);

-- ---------------------------------------------------------------- payments
-- Append-only: corrections are voids, never edits or deletes.
create table payment (
  id                      uuid primary key default gen_random_uuid(),
  outing_id               uuid not null references outing(id) on delete cascade,
  participant_id          uuid not null references participant(id) on delete cascade,
  amount_minor            bigint not null check (amount_minor > 0),
  currency                currency_code not null,
  amount_accounting_minor bigint not null check (amount_accounting_minor > 0),
  rate_id                 uuid references exchange_rate(id),
  method                  payment_method not null default 'cash',
  note                    text not null default '' check (length(note) <= 200),
  recorded_at             timestamptz not null default now(),
  recorded_by_session     uuid references organizer_session(id) on delete set null,
  voided_at               timestamptz,
  void_reason             text,
  check ((voided_at is null) = (void_reason is null))
);
create index payment_participant_idx on payment(participant_id);

-- ---------------------------------------------------------------- audit & infra
create table audit_event (
  id          bigint generated always as identity primary key,
  outing_id   uuid not null references outing(id) on delete cascade,
  actor_type  actor_type not null,
  actor_id    uuid,
  action      text not null,
  entity      text not null,
  entity_id   uuid,
  before      jsonb,
  after       jsonb,
  created_at  timestamptz not null default now()
);
create index audit_event_outing_idx on audit_event(outing_id, created_at);

create function audit_event_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_event is append-only';
end $$;
create trigger audit_event_no_update before update on audit_event
  for each row execute function audit_event_immutable();
create trigger audit_event_no_delete before delete on audit_event
  for each row when (pg_trigger_depth() = 0)
  execute function audit_event_immutable();

create table idempotency_key (
  outing_id  uuid not null references outing(id) on delete cascade,
  key        text not null check (length(key) between 8 and 80),
  actor      text not null,
  response   jsonb not null,
  created_at timestamptz not null default now(),
  primary key (outing_id, key)
);

create table rate_limit_bucket (
  key          text primary key,
  count        int not null default 0,
  window_start timestamptz not null default now(),
  locked_until timestamptz
);

-- ---------------------------------------------------------------- lock down
do $$
declare t text;
begin
  for t in
    select tablename from pg_tables where schemaname = 'public'
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema public from anon, authenticated';
    execute 'revoke all on all sequences in schema public from anon, authenticated';
  end if;
end $$;
