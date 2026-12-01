-- Newer Supabase projects don't auto-grant table privileges on the public
-- schema. Grant exactly what the server (service_role) needs; browsers
-- (anon / authenticated) keep no access at all.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant usage on schema public to service_role';
    execute 'grant select, insert, update, delete on all tables in schema public to service_role';
    execute 'grant usage, select on all sequences in schema public to service_role';
    execute 'grant execute on all functions in schema public to service_role';
    -- The audit log is append-only even for the server. (Deleting a whole
    -- outing still cascades: FK actions run with the table owner's rights.)
    execute 'revoke update, delete, truncate on audit_event from service_role';
    -- Keep future objects consistent.
    execute 'alter default privileges in schema public grant select, insert, update, delete on tables to service_role';
    execute 'alter default privileges in schema public grant usage, select on sequences to service_role';
    execute 'alter default privileges in schema public grant execute on functions to service_role';
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema public from anon, authenticated';
    execute 'revoke all on all sequences in schema public from anon, authenticated';
    execute 'revoke execute on all functions in schema public from anon, authenticated';
    execute 'alter default privileges in schema public revoke all on tables from anon, authenticated';
    execute 'alter default privileges in schema public revoke all on sequences from anon, authenticated';
    execute 'alter default privileges in schema public revoke execute on functions from anon, authenticated, public';
  end if;
end $$;
