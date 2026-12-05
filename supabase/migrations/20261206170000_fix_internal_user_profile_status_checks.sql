-- Correct the admin profile-update RPC.
-- Account status transitions are handled exclusively by update_internal_user_status().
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
  from public.users u
  join public.roles r on r.id = u.role_id
  join public.role_permissions rp on rp.role_id = u.role_id
  where u.id = p_actor_id
    and u.status = 'Active'
    and rp.permission_key = 'administration.users.edit';
  if not found then
    raise exception using errcode = '42501', message = 'User update is not authorized';
  end if;

  select * into v_user from public.users where id = p_user_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'User not found';
  end if;

  if p_role_id is not null and p_role_id <> v_user.role_id then
    if not exists (select 1 from public.roles where id = p_role_id) then
      raise exception using errcode = '23503', message = 'Role does not exist';
    end if;
    if not exists (
      select 1 from public.role_permissions rp
      where rp.role_id = v_actor.role_id
        and rp.permission_key = 'administration.roles.manage'
    ) then
      raise exception using errcode = '42501', message = 'Role assignment is not authorized';
    end if;
  end if;

  v_before := jsonb_build_object(
    'fullName', v_user.full_name,
    'nickname', v_user.nickname,
    'department', v_user.department,
    'branch', v_user.branch,
    'phone', v_user.phone,
    'roleId', v_user.role_id
  );

  update public.users set
    full_name = coalesce(nullif(trim(p_full_name), ''), full_name),
    nickname = coalesce(nullif(trim(p_nickname), ''), nickname),
    department = coalesce(nullif(trim(p_department), ''), department),
    branch = coalesce(nullif(trim(p_branch), ''), branch),
    phone = coalesce(p_phone, phone),
    role_id = coalesce(p_role_id, role_id)
  where id = p_user_id
  returning * into v_user;

  insert into public.audit_logs (
    id, actor_id, actor_name, actor_role, actor_email, actor_role_id, entity_type,
    entity_id, action, before_state, after_state, request_id, metadata
  ) values (
    gen_random_uuid()::text, v_actor.id::text, v_actor.email, v_actor.role_name,
    v_actor.email, v_actor.role_id, 'User', v_user.id::text, 'user.admin_profile_updated',
    v_before,
    jsonb_build_object(
      'fullName', v_user.full_name,
      'nickname', v_user.nickname,
      'department', v_user.department,
      'branch', v_user.branch,
      'phone', v_user.phone,
      'roleId', v_user.role_id
    ),
    p_request_id,
    '{"source":"user_admin_api"}'::jsonb
  );

  return to_jsonb(v_user);
end;
$$;

revoke all on function public.update_internal_user_profile(uuid, uuid, text, text, text, text, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.update_internal_user_profile(uuid, uuid, text, text, text, text, text, text, uuid)
  to service_role;
