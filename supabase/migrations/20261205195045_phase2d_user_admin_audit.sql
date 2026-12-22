-- Persistent profile fields and auditable user administration.
alter table public.users
  add column if not exists nickname text,
  add column if not exists invitation_sent_at timestamptz;

update public.users
set nickname = split_part(trim(full_name), ' ', 1)
where nickname is null or trim(nickname) = '';

alter table public.users
  alter column nickname set default '',
  alter column nickname set not null;

alter table public.audit_logs
  add column if not exists actor_email text,
  add column if not exists actor_role_id text references public.roles(id),
  add column if not exists request_id uuid,
  add column if not exists metadata jsonb not null default '{}'::jsonb;

create index if not exists audit_logs_request_id_idx
  on public.audit_logs (request_id)
  where request_id is not null;

revoke insert, update, delete on public.audit_logs from anon, authenticated;

create or replace function public.create_internal_user_profile(
  p_actor_id uuid,
  p_user_id uuid,
  p_email text,
  p_full_name text,
  p_nickname text,
  p_role_id text,
  p_department text,
  p_branch text,
  p_phone text,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor record;
  v_role_name text;
  v_created public.users;
begin
  if coalesce((select auth.jwt() ->> 'role'), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'Service role required';
  end if;

  select u.id, u.email, u.role_id, r.name as role_name
  into v_actor
  from public.users u
  join public.roles r on r.id = u.role_id
  join public.role_permissions rp on rp.role_id = u.role_id
  where u.id = p_actor_id
    and u.status = 'Active'
    and rp.permission_key = 'administration.users.create';

  if not found then
    raise exception using errcode = '42501', message = 'User invitation is not authorized';
  end if;

  if p_role_id <> v_actor.role_id and not exists (
    select 1 from public.role_permissions rp
    where rp.role_id = v_actor.role_id
      and rp.permission_key = 'administration.roles.manage'
  ) then
    raise exception using errcode = '42501', message = 'Role assignment is not authorized';
  end if;

  select r.name into v_role_name from public.roles r where r.id = p_role_id;
  if v_role_name is null then
    raise exception using errcode = '23503', message = 'Role does not exist';
  end if;

  insert into public.users (
    id, email, full_name, nickname, role_id, status, department, branch, phone, invited_by, invitation_sent_at
  ) values (
    p_user_id, lower(trim(p_email)), trim(p_full_name), trim(p_nickname), p_role_id,
    'Invited', trim(p_department), trim(p_branch), nullif(trim(p_phone), ''), p_actor_id, now()
  ) returning * into v_created;

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, actor_email, actor_role_id, entity_type,
    entity_id, action, before_state, after_state, request_id, metadata
  ) values (
    gen_random_uuid()::text, v_actor.id::text, v_actor.email, v_actor.role_name,
    v_actor.email, v_actor.role_id, 'User', v_created.id::text, 'user.invited', null,
    jsonb_build_object('fullName', v_created.full_name, 'roleId', v_created.role_id,
      'status', v_created.status), p_request_id, '{"source":"user_admin_api"}'::jsonb
  );

  return jsonb_build_object('id', v_created.id, 'email', v_created.email);
end;
$$;

create or replace function public.mark_invitation_resent(
  p_actor_id uuid,
  p_user_id uuid,
  p_request_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor record;
  v_user public.users;
begin
  if coalesce((select auth.jwt() ->> 'role'), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'Service role required';
  end if;
  select u.id, u.email, u.role_id, r.name as role_name into v_actor
  from public.users u join public.roles r on r.id = u.role_id
  join public.role_permissions rp on rp.role_id = u.role_id
  where u.id = p_actor_id and u.status = 'Active'
    and rp.permission_key = 'administration.users.create';
  if not found then
    raise exception using errcode = '42501', message = 'Invitation resend is not authorized';
  end if;
  select * into v_user from public.users where id = p_user_id and status = 'Invited' for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Pending invitation not found';
  end if;
  update public.users set invitation_sent_at = now() where id = p_user_id;
  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, actor_email, actor_role_id, entity_type,
    entity_id, action, before_state, after_state, request_id, metadata
  ) values (
    gen_random_uuid()::text, v_actor.id::text, v_actor.email, v_actor.role_name,
    v_actor.email, v_actor.role_id, 'User', v_user.id::text, 'user.invitation_resent',
    jsonb_build_object('invitationSentAt', v_user.invitation_sent_at),
    jsonb_build_object('invitationSentAt', now()), p_request_id,
    '{"source":"user_admin_api"}'::jsonb
  );
end;
$$;

create or replace function public.update_own_internal_profile(
  p_full_name text,
  p_nickname text,
  p_department text,
  p_branch text,
  p_phone text,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user public.users;
  v_role_name text;
  v_before jsonb;
begin
  if (select auth.uid()) is null then
    raise exception using errcode = '42501', message = 'Authentication required';
  end if;

  select * into v_user from public.users
  where id = (select auth.uid()) and status = 'Active' for update;
  if not found then
    raise exception using errcode = '42501', message = 'Active operator required';
  end if;

  v_before := jsonb_build_object(
    'fullName', v_user.full_name, 'nickname', v_user.nickname,
    'department', v_user.department, 'branch', v_user.branch, 'phone', v_user.phone
  );

  update public.users set
    full_name = coalesce(nullif(trim(p_full_name), ''), full_name),
    nickname = coalesce(nullif(trim(p_nickname), ''), nickname),
    department = coalesce(nullif(trim(p_department), ''), department),
    branch = coalesce(nullif(trim(p_branch), ''), branch),
    phone = coalesce(p_phone, phone)
  where id = v_user.id returning * into v_user;
  select r.name into v_role_name from public.roles r where r.id = v_user.role_id;

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, actor_email, actor_role_id, entity_type,
    entity_id, action, before_state, after_state, request_id, metadata
  ) values (
    gen_random_uuid()::text, v_user.id::text, v_user.full_name, v_role_name,
    v_user.email, v_user.role_id, 'User', v_user.id::text, 'user.profile_updated',
    v_before, jsonb_build_object('fullName', v_user.full_name, 'nickname', v_user.nickname,
      'department', v_user.department, 'branch', v_user.branch, 'phone', v_user.phone),
    p_request_id, '{"source":"self_profile_api"}'::jsonb
  );

  return to_jsonb(v_user);
end;
$$;

create or replace function public.update_internal_user_profile(
  p_actor_id uuid,
  p_user_id uuid,
  p_full_name text,
  p_nickname text,
  p_department text,
  p_branch text,
  p_phone text,
  p_role_id text,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor record;
  v_user public.users;
  v_before jsonb;
begin
  if coalesce((select auth.jwt() ->> 'role'), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'Service role required';
  end if;

  select u.id, u.email, u.role_id, r.name as role_name into v_actor
  from public.users u join public.roles r on r.id = u.role_id
  join public.role_permissions rp on rp.role_id = u.role_id
  where u.id = p_actor_id and u.status = 'Active'
    and rp.permission_key = 'administration.users.edit';
  if not found then
    raise exception using errcode = '42501', message = 'User update is not authorized';
  end if;

  select * into v_user from public.users where id = p_user_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'User not found';
  end if;
  if v_user.status = 'Invited' and p_status = 'Active' then
    raise exception using errcode = '22023', message = 'Pending invitations must be accepted by the invitee';
  end if;
  if p_status = 'Invited' and v_user.status <> 'Invited' then
    raise exception using errcode = '22023', message = 'Existing accounts cannot be returned to invitation state';
  end if;

  if p_role_id is not null and p_role_id <> v_user.role_id then
    if not exists (select 1 from public.roles where id = p_role_id) then
      raise exception using errcode = '23503', message = 'Role does not exist';
    end if;
    if not exists (select 1 from public.role_permissions rp
      where rp.role_id = v_actor.role_id and rp.permission_key = 'administration.roles.manage') then
      raise exception using errcode = '42501', message = 'Role assignment is not authorized';
    end if;
  end if;

  v_before := jsonb_build_object('fullName', v_user.full_name, 'nickname', v_user.nickname,
    'department', v_user.department, 'branch', v_user.branch, 'phone', v_user.phone,
    'roleId', v_user.role_id);
  update public.users set
    full_name = coalesce(nullif(trim(p_full_name), ''), full_name),
    nickname = coalesce(nullif(trim(p_nickname), ''), nickname),
    department = coalesce(nullif(trim(p_department), ''), department),
    branch = coalesce(nullif(trim(p_branch), ''), branch),
    phone = coalesce(p_phone, phone),
    role_id = coalesce(p_role_id, role_id)
  where id = p_user_id returning * into v_user;

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, actor_email, actor_role_id, entity_type,
    entity_id, action, before_state, after_state, request_id, metadata
  ) values (
    gen_random_uuid()::text, v_actor.id::text, v_actor.email, v_actor.role_name,
    v_actor.email, v_actor.role_id, 'User', v_user.id::text, 'user.admin_profile_updated',
    v_before, jsonb_build_object('fullName', v_user.full_name, 'nickname', v_user.nickname,
      'department', v_user.department, 'branch', v_user.branch, 'phone', v_user.phone,
      'roleId', v_user.role_id), p_request_id, '{"source":"user_admin_api"}'::jsonb
  );

  return to_jsonb(v_user);
end;
$$;

create or replace function public.update_internal_user_status(
  p_actor_id uuid,
  p_user_id uuid,
  p_status text,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor record;
  v_user public.users;
  v_before jsonb;
begin
  if coalesce((select auth.jwt() ->> 'role'), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'Service role required';
  end if;
  if p_status not in ('Invited', 'Active', 'Suspended', 'Disabled') then
    raise exception using errcode = '22023', message = 'Invalid account status';
  end if;
  if p_actor_id = p_user_id then
    raise exception using errcode = '42501', message = 'Operators cannot change their own account status';
  end if;

  select u.id, u.email, u.role_id, r.name as role_name into v_actor
  from public.users u join public.roles r on r.id = u.role_id
  join public.role_permissions rp on rp.role_id = u.role_id
  where u.id = p_actor_id and u.status = 'Active'
    and rp.permission_key = 'administration.users.edit';
  if not found then
    raise exception using errcode = '42501', message = 'User status update is not authorized';
  end if;

  select * into v_user from public.users where id = p_user_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'User not found';
  end if;
  v_before := jsonb_build_object('status', v_user.status);
  update public.users set status = p_status where id = p_user_id returning * into v_user;

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, actor_email, actor_role_id, entity_type,
    entity_id, action, before_state, after_state, request_id, metadata
  ) values (
    gen_random_uuid()::text, v_actor.id::text, v_actor.email, v_actor.role_name,
    v_actor.email, v_actor.role_id, 'User', v_user.id::text, 'user.status_changed',
    v_before, jsonb_build_object('status', v_user.status), p_request_id,
    '{"source":"user_admin_api"}'::jsonb
  );

  return jsonb_build_object('id', v_user.id, 'status', v_user.status);
end;
$$;

create or replace function public.accept_internal_invitation(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user public.users;
  v_role_name text;
begin
  if (select auth.uid()) is null then
    raise exception using errcode = '42501', message = 'Authentication required';
  end if;

  select * into v_user from public.users
  where id = (select auth.uid()) and status = 'Invited' for update;
  if not found then
    raise exception using errcode = '42501', message = 'Pending invitation required';
  end if;

  update public.users set status = 'Active' where id = v_user.id returning * into v_user;
  select r.name into v_role_name from public.roles r where r.id = v_user.role_id;
  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, actor_email, actor_role_id, entity_type,
    entity_id, action, before_state, after_state, request_id,
    metadata
  ) values (
    gen_random_uuid()::text, v_user.id::text, v_user.full_name, v_role_name,
    v_user.email, v_user.role_id, 'User', v_user.id::text, 'user.invitation_accepted',
    '{"status":"Invited"}'::jsonb, '{"status":"Active"}'::jsonb,
    p_request_id, '{"source":"invitation_acceptance"}'::jsonb
  );
  return jsonb_build_object('id', v_user.id, 'status', v_user.status);
end;
$$;

revoke all on function public.create_internal_user_profile(uuid, uuid, text, text, text, text, text, text, text, uuid) from public, anon, authenticated;
revoke all on function public.mark_invitation_resent(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.update_own_internal_profile(text, text, text, text, text, uuid) from public, anon, authenticated;
revoke all on function public.update_internal_user_profile(uuid, uuid, text, text, text, text, text, text, uuid) from public, anon, authenticated;
revoke all on function public.update_internal_user_status(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.accept_internal_invitation(uuid) from public, anon, authenticated;

grant execute on function public.create_internal_user_profile(uuid, uuid, text, text, text, text, text, text, text, uuid) to service_role;
grant execute on function public.mark_invitation_resent(uuid, uuid, uuid) to service_role;
grant execute on function public.update_own_internal_profile(text, text, text, text, text, uuid) to authenticated;
grant execute on function public.update_internal_user_profile(uuid, uuid, text, text, text, text, text, text, uuid) to service_role;
grant execute on function public.update_internal_user_status(uuid, uuid, text, uuid) to service_role;
grant execute on function public.accept_internal_invitation(uuid) to authenticated;
