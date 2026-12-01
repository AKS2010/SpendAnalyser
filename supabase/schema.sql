-- SpendAnalyser cloud sync schema. Run once in your Supabase project: SQL Editor → New query → paste → Run.
-- Each row is one encrypted record (transaction, account, budget...). Row Level Security means a signed-in
-- user can only ever read or write their own rows, and payloads are encrypted on the device before upload.

create sequence if not exists public.records_seq;

create table if not exists public.records (
  user_id        uuid    not null default auth.uid() references auth.users(id) on delete cascade,
  id             text    not null,
  kind           text    not null,
  payload        text,
  client_updated bigint  not null,
  deleted        boolean not null default false,
  seq            bigint  not null default nextval('public.records_seq'),
  primary key (user_id, id)
);
create index if not exists records_user_seq on public.records (user_id, seq);

alter table public.records enable row level security;

drop policy if exists "records_select_own" on public.records;
drop policy if exists "records_insert_own" on public.records;
drop policy if exists "records_update_own" on public.records;
drop policy if exists "records_delete_own" on public.records;
create policy "records_select_own" on public.records for select to authenticated using (auth.uid() = user_id);
create policy "records_insert_own" on public.records for insert to authenticated with check (auth.uid() = user_id);
create policy "records_update_own" on public.records for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "records_delete_own" on public.records for delete to authenticated using (auth.uid() = user_id);

-- Last write wins: an older edit never overwrites a newer one. Every accepted change gets a new
-- sequence number so other devices can fetch "everything since seq N".
create or replace function public.records_lww() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.client_updated < old.client_updated then
    return old;
  end if;
  new.seq := nextval('public.records_seq');
  return new;
end $$;

drop trigger if exists records_lww on public.records;
create trigger records_lww before insert or update on public.records
  for each row execute function public.records_lww();

revoke all on public.records from anon;
grant select, insert, update, delete on public.records to authenticated;
grant usage, select on sequence public.records_seq to authenticated;
