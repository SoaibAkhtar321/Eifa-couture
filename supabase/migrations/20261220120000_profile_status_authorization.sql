-- An inactive/deleted administrator must not retain elevated permissions.
-- This updates the existing RLS role helper without changing table structure.
create or replace function public.auth_role()
returns public.user_role
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles
  where id = auth.uid() and is_active and deleted_at is null;
$$;

-- Ordinary profile edits must not reactivate a suspended or deleted account.
-- Trusted service operations and active administrators retain status management.
create or replace function public.guard_profile_status()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null
     and (new.is_active is distinct from old.is_active
          or new.deleted_at is distinct from old.deleted_at)
     and not public.is_admin() then
    raise exception 'only_admin_can_change_profile_status' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_status_guard on public.profiles;
create trigger trg_profiles_status_guard
  before update on public.profiles
  for each row execute function public.guard_profile_status();
