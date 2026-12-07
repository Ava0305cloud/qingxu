-- 晴序 Qingxu V0.31 cloud sync schema
-- Run this entire file once in Supabase Dashboard -> SQL Editor.
-- The browser uploads only AES-256-GCM ciphertext. Never expose a service_role key.

create table if not exists public.qingxu_vault (
  user_id uuid primary key references auth.users(id) on delete cascade,
  salt text not null,
  encrypted_payload text not null,
  revision bigint not null default 1 check (revision > 0),
  updated_at timestamptz not null default now()
);

alter table public.qingxu_vault enable row level security;
grant usage on schema public to authenticated;
revoke all on table public.qingxu_vault from anon, public;
grant select, insert, update, delete on table public.qingxu_vault to authenticated;

drop policy if exists "Qingxu users can read own vault" on public.qingxu_vault;
drop policy if exists "Qingxu users can insert own vault" on public.qingxu_vault;
drop policy if exists "Qingxu users can update own vault" on public.qingxu_vault;
drop policy if exists "Qingxu users can delete own vault" on public.qingxu_vault;

create policy "Qingxu users can read own vault"
  on public.qingxu_vault for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Qingxu users can insert own vault"
  on public.qingxu_vault for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Qingxu users can update own vault"
  on public.qingxu_vault for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Qingxu users can delete own vault"
  on public.qingxu_vault for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Private bucket for encrypted medical attachments, reading images and life images.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('qingxu-private', 'qingxu-private', false, 11534336, array['application/octet-stream'])
on conflict (id) do update
set public = false,
    file_size_limit = 11534336,
    allowed_mime_types = array['application/octet-stream'];

drop policy if exists "Qingxu users can read own encrypted files" on storage.objects;
drop policy if exists "Qingxu users can upload own encrypted files" on storage.objects;
drop policy if exists "Qingxu users can update own encrypted files" on storage.objects;
drop policy if exists "Qingxu users can delete own encrypted files" on storage.objects;

create policy "Qingxu users can read own encrypted files"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'qingxu-private'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "Qingxu users can upload own encrypted files"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'qingxu-private'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "Qingxu users can update own encrypted files"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'qingxu-private'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'qingxu-private'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy "Qingxu users can delete own encrypted files"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'qingxu-private'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Keep the last 20 encrypted snapshots so the user can restore an earlier revision.
create table if not exists public.qingxu_vault_history (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  revision bigint not null,
  salt text not null,
  encrypted_payload text not null,
  created_at timestamptz not null default now(),
  unique (user_id, revision)
);

alter table public.qingxu_vault_history enable row level security;
revoke all on table public.qingxu_vault_history from anon, public;
grant select, insert, delete on table public.qingxu_vault_history to authenticated;

drop policy if exists "Qingxu users can read own vault history" on public.qingxu_vault_history;
drop policy if exists "Qingxu users can insert own vault history" on public.qingxu_vault_history;
drop policy if exists "Qingxu users can delete own vault history" on public.qingxu_vault_history;

create policy "Qingxu users can read own vault history"
  on public.qingxu_vault_history for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Qingxu users can insert own vault history"
  on public.qingxu_vault_history for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Qingxu users can delete own vault history"
  on public.qingxu_vault_history for delete to authenticated
  using ((select auth.uid()) = user_id);
