-- Run this script in Supabase SQL Editor before using the app.
-- Public sign-ups may stay enabled: new users are created as inactive "pending"
-- profiles and cannot access app data until an Admin activates them.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  owner_id uuid references public.profiles(id) on delete restrict,
  email text not null,
  full_name text not null default '',
  role text not null default 'pending' check (role in ('admin', 'sale', 'pending')),
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  code text not null,
  floor integer not null default 1,
  area numeric(8,2) not null default 0,
  price bigint not null default 0 check (price >= 0),
  deposit bigint not null default 0 check (deposit >= 0),
  status text not null default 'available' check (status in ('available', 'reserved', 'occupied')),
  reserved_by uuid references public.profiles(id) on delete set null,
  tenant text not null default '',
  phone text not null default '',
  contract_end date,
  description text not null default '',
  images text[] not null default '{}',
  videos text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, code)
);

create table if not exists public.property_settings (
  owner_id uuid primary key references public.profiles(id) on delete cascade,
  brand text not null default '',
  address text not null default '',
  phone text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists public.bookings_issues (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  created_by uuid not null references public.profiles(id) on delete restrict,
  room_id uuid references public.rooms(id) on delete set null,
  kind text not null check (kind in ('booking', 'issue')),
  customer_name text not null default '',
  phone text not null default '',
  scheduled_at timestamptz,
  stage text not null default 'new' check (stage in ('new', 'contacted', 'viewed', 'booked', 'cancelled')),
  note text not null default '',
  title text not null default '',
  description text not null default '',
  status text not null default 'open' check (status in ('open', 'done')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists rooms_owner_status_idx on public.rooms(owner_id, status);
create index if not exists bookings_issues_owner_kind_idx on public.bookings_issues(owner_id, kind, created_at desc);
create index if not exists bookings_issues_creator_idx on public.bookings_issues(created_by, created_at desc);
create index if not exists profiles_owner_id_idx on public.profiles(owner_id);

create or replace function public.current_profile_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select p.role
  from public.profiles p
  where p.id = auth.uid() and p.is_active
$$;

create or replace function public.current_owner_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select case when p.role = 'admin' then p.id else p.owner_id end
  from public.profiles p
  where p.id = auth.uid() and p.is_active and p.role in ('admin', 'sale')
$$;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  tenant_owner uuid;
begin
  select p.id into tenant_owner
  from public.profiles p
  where p.role = 'admin' and p.is_active
  order by p.created_at
  limit 1;

  insert into public.profiles (id, owner_id, email, full_name, role, is_active)
  values (
    new.id,
    tenant_owner,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    'pending',
    false
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create or replace function public.guard_profile_updates()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    return new;
  end if;

  if old.id = auth.uid() then
    if new.id is distinct from old.id
      or new.role is distinct from old.role
      or new.owner_id is distinct from old.owner_id
      or new.is_active is distinct from old.is_active
      or new.email is distinct from old.email then
      raise exception 'Users cannot change their own role or access state';
    end if;
    return new;
  end if;

  if public.current_profile_role() <> 'admin'
    or new.id is distinct from old.id
    or old.owner_id is distinct from public.current_owner_id()
    or new.owner_id is distinct from old.owner_id
    or old.role not in ('sale', 'pending')
    or new.role not in ('sale', 'pending')
    or new.email is distinct from old.email then
    raise exception 'Not permitted to modify this profile';
  end if;
  return new;
end;
$$;

create or replace function public.guard_room_updates()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor_role text;
begin
  if auth.uid() is null then
    return new;
  end if;

  actor_role := public.current_profile_role();
  if new.id is distinct from old.id or new.created_at is distinct from old.created_at then
    raise exception 'Room identity and creation time cannot be changed';
  end if;
  if actor_role = 'admin' then
    if new.owner_id is distinct from old.owner_id then
      raise exception 'Room ownership cannot be changed';
    end if;
    return new;
  end if;

  if actor_role <> 'sale'
    or new.owner_id is distinct from old.owner_id
    or new.code is distinct from old.code
    or new.floor is distinct from old.floor
    or new.area is distinct from old.area
    or new.price is distinct from old.price
    or new.deposit is distinct from old.deposit
    or new.tenant is distinct from old.tenant
    or new.phone is distinct from old.phone
    or new.contract_end is distinct from old.contract_end
    or new.description is distinct from old.description
    or new.images is distinct from old.images
    or new.videos is distinct from old.videos then
    raise exception 'Sales may only update reservation status';
  end if;

  if old.status = 'available' and new.status = 'reserved'
    and new.reserved_by = auth.uid() then
    return new;
  end if;

  if old.status = 'reserved' and old.reserved_by = auth.uid()
    and new.status = 'available' and new.reserved_by is null then
    return new;
  end if;

  raise exception 'Sales may only reserve or release their own room hold';
end;
$$;

create or replace function public.guard_booking_issue_updates()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or public.current_profile_role() = 'admin' then
    if new.id is distinct from old.id
      or new.created_at is distinct from old.created_at
      or new.owner_id is distinct from old.owner_id
      or new.created_by is distinct from old.created_by
      or new.kind is distinct from old.kind then
      raise exception 'Record ownership and type cannot be changed';
    end if;
    return new;
  end if;

  if public.current_profile_role() <> 'sale'
    or old.kind <> 'booking'
    or new.owner_id is distinct from old.owner_id
    or new.created_by is distinct from old.created_by
    or new.kind is distinct from old.kind
    or new.created_at is distinct from old.created_at
    or new.room_id is distinct from old.room_id
    or new.customer_name is distinct from old.customer_name
    or new.phone is distinct from old.phone
    or new.scheduled_at is distinct from old.scheduled_at
    or new.title is distinct from old.title
    or new.description is distinct from old.description
    or new.status is distinct from old.status then
    raise exception 'Sales may only update their booking progress and notes';
  end if;
  return new;
end;
$$;

create or replace function public.guard_booking_issue_room_scope()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.room_id is not null and not exists (
    select 1
    from public.rooms r
    where r.id = new.room_id and r.owner_id = new.owner_id
  ) then
    raise exception 'The selected room does not belong to this property';
  end if;
  return new;
end;
$$;

drop trigger if exists auth_user_profile_created on auth.users;
create trigger auth_user_profile_created
after insert on auth.users
for each row execute function public.handle_new_auth_user();

drop trigger if exists profiles_updated_at on public.profiles;
create trigger profiles_updated_at before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists profiles_guard_update on public.profiles;
create trigger profiles_guard_update before update on public.profiles
for each row execute function public.guard_profile_updates();

drop trigger if exists property_settings_updated_at on public.property_settings;
create trigger property_settings_updated_at before update on public.property_settings
for each row execute function public.set_updated_at();

drop trigger if exists rooms_updated_at on public.rooms;
create trigger rooms_updated_at before update on public.rooms
for each row execute function public.set_updated_at();

drop trigger if exists rooms_guard_update on public.rooms;
create trigger rooms_guard_update before update on public.rooms
for each row execute function public.guard_room_updates();

drop trigger if exists bookings_issues_updated_at on public.bookings_issues;
create trigger bookings_issues_updated_at before update on public.bookings_issues
for each row execute function public.set_updated_at();

drop trigger if exists bookings_issues_guard_update on public.bookings_issues;
create trigger bookings_issues_guard_update before update on public.bookings_issues
for each row execute function public.guard_booking_issue_updates();

drop trigger if exists bookings_issues_room_scope on public.bookings_issues;
create trigger bookings_issues_room_scope before insert or update of room_id, owner_id on public.bookings_issues
for each row execute function public.guard_booking_issue_room_scope();

insert into public.profiles (id, owner_id, email, full_name, role, is_active)
select
  u.id,
  (select p.id from public.profiles p where p.role = 'admin' and p.is_active order by p.created_at limit 1),
  coalesce(u.email, ''),
  coalesce(u.raw_user_meta_data ->> 'full_name', ''),
  'pending',
  false
from auth.users u
on conflict (id) do nothing;

alter table public.profiles enable row level security;
alter table public.property_settings enable row level security;
alter table public.rooms enable row level security;
alter table public.bookings_issues enable row level security;

drop policy if exists "Owner admin reads property settings" on public.property_settings;
create policy "Owner admin reads property settings" on public.property_settings
for select to authenticated
using (
  public.current_profile_role() = 'admin'
  and owner_id = public.current_owner_id()
);

drop policy if exists "Owner admin inserts property settings" on public.property_settings;
create policy "Owner admin inserts property settings" on public.property_settings
for insert to authenticated
with check (
  public.current_profile_role() = 'admin'
  and owner_id = public.current_owner_id()
);

drop policy if exists "Owner admin updates property settings" on public.property_settings;
create policy "Owner admin updates property settings" on public.property_settings
for update to authenticated
using (
  public.current_profile_role() = 'admin'
  and owner_id = public.current_owner_id()
)
with check (
  public.current_profile_role() = 'admin'
  and owner_id = public.current_owner_id()
);

drop policy if exists "Profiles self or owner admin read" on public.profiles;
create policy "Profiles self or owner admin read" on public.profiles
for select to authenticated
using (
  id = auth.uid()
  or (
    public.current_profile_role() = 'admin'
    and owner_id = public.current_owner_id()
  )
);

drop policy if exists "Owner admin updates sale profiles" on public.profiles;
create policy "Owner admin updates sale profiles" on public.profiles
for update to authenticated
using (
  public.current_profile_role() = 'admin'
  and owner_id = public.current_owner_id()
  and id <> auth.uid()
  and role in ('sale', 'pending')
)
with check (
  public.current_profile_role() = 'admin'
  and owner_id = public.current_owner_id()
  and role in ('sale', 'pending')
);

drop policy if exists "Tenant members read rooms" on public.rooms;
create policy "Tenant members read rooms" on public.rooms
for select to authenticated
using (
  public.current_profile_role() in ('admin', 'sale')
  and owner_id = public.current_owner_id()
);

drop policy if exists "Owner admin inserts rooms" on public.rooms;
create policy "Owner admin inserts rooms" on public.rooms
for insert to authenticated
with check (
  public.current_profile_role() = 'admin'
  and owner_id = public.current_owner_id()
);

drop policy if exists "Tenant members update rooms" on public.rooms;
create policy "Tenant members update rooms" on public.rooms
for update to authenticated
using (
  public.current_profile_role() in ('admin', 'sale')
  and owner_id = public.current_owner_id()
)
with check (
  public.current_profile_role() in ('admin', 'sale')
  and owner_id = public.current_owner_id()
);

drop policy if exists "Owner admin deletes rooms" on public.rooms;
create policy "Owner admin deletes rooms" on public.rooms
for delete to authenticated
using (
  public.current_profile_role() = 'admin'
  and owner_id = public.current_owner_id()
);

drop policy if exists "Tenant members read bookings and issues" on public.bookings_issues;
create policy "Tenant members read bookings and issues" on public.bookings_issues
for select to authenticated
using (
  owner_id = public.current_owner_id()
  and (
    public.current_profile_role() = 'admin'
    or (public.current_profile_role() = 'sale' and created_by = auth.uid())
  )
);

drop policy if exists "Tenant members create bookings and issues" on public.bookings_issues;
create policy "Tenant members create bookings and issues" on public.bookings_issues
for insert to authenticated
with check (
  public.current_profile_role() in ('admin', 'sale')
  and owner_id = public.current_owner_id()
  and created_by = auth.uid()
  and stage = 'new'
  and status = 'open'
);

drop policy if exists "Owner admin or creator updates records" on public.bookings_issues;
create policy "Owner admin or creator updates records" on public.bookings_issues
for update to authenticated
using (
  owner_id = public.current_owner_id()
  and (
    public.current_profile_role() = 'admin'
    or (public.current_profile_role() = 'sale' and created_by = auth.uid() and kind = 'booking')
  )
)
with check (
  owner_id = public.current_owner_id()
  and (
    public.current_profile_role() = 'admin'
    or (public.current_profile_role() = 'sale' and created_by = auth.uid() and kind = 'booking')
  )
);

drop policy if exists "Owner admin deletes bookings and issues" on public.bookings_issues;
create policy "Owner admin deletes bookings and issues" on public.bookings_issues
for delete to authenticated
using (
  public.current_profile_role() = 'admin'
  and owner_id = public.current_owner_id()
);

grant usage on schema public to authenticated;
grant select, update on public.profiles to authenticated;
grant select, insert, update on public.property_settings to authenticated;
grant select, insert, update, delete on public.rooms to authenticated;
grant select, insert, update, delete on public.bookings_issues to authenticated;
grant execute on function public.current_profile_role() to authenticated;
grant execute on function public.current_owner_id() to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'room-photos',
  'room-photos',
  true,
  10485760,
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/avif']
)
on conflict (id) do update
set public = true,
    file_size_limit = 10485760,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/avif'];

drop policy if exists "Public can view room photos" on storage.objects;
create policy "Public can view room photos" on storage.objects
for select to public
using (bucket_id = 'room-photos');

drop policy if exists "Owner admin uploads room photos" on storage.objects;
create policy "Owner admin uploads room photos" on storage.objects
for insert to authenticated
with check (
  bucket_id = 'room-photos'
  and public.current_profile_role() = 'admin'
  and (storage.foldername(name))[1] = public.current_owner_id()::text
);

drop policy if exists "Owner admin updates room photos" on storage.objects;
create policy "Owner admin updates room photos" on storage.objects
for update to authenticated
using (
  bucket_id = 'room-photos'
  and public.current_profile_role() = 'admin'
  and (storage.foldername(name))[1] = public.current_owner_id()::text
)
with check (
  bucket_id = 'room-photos'
  and public.current_profile_role() = 'admin'
  and (storage.foldername(name))[1] = public.current_owner_id()::text
);

drop policy if exists "Owner admin deletes room photos" on storage.objects;
create policy "Owner admin deletes room photos" on storage.objects
for delete to authenticated
using (
  bucket_id = 'room-photos'
  and public.current_profile_role() = 'admin'
  and (storage.foldername(name))[1] = public.current_owner_id()::text
);

-- Bootstrap the first owner after creating that user in Supabase Authentication:
-- do $$
-- declare owner_user_id uuid;
-- begin
--   select id into owner_user_id from public.profiles
--   where email = 'owner@example.com' order by created_at limit 1;
--   if owner_user_id is null then raise exception 'Owner auth user was not found'; end if;
--   update public.profiles
--   set owner_id = owner_user_id,
--       role = case when id = owner_user_id then 'admin' else 'pending' end,
--       is_active = (id = owner_user_id)
--   where id = owner_user_id or owner_id is null;
-- end $$;
--
-- Create/invite Sale users in Supabase Authentication. They start as inactive
-- pending profiles. An Admin can activate them in the app.
