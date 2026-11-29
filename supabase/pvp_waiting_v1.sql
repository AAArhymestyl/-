/* 神降计划 PVP · 等待对局 20 分钟超时与主动退出
 *
 * 执行：node 02_开发工具/构建脚本/apply-supabase-sql.mjs <本文件> --apply
 */
begin;

-- 1. 等待截止时间 -----------------------------------------------------------
alter table public.pvp_matches
  add column if not exists wait_deadline timestamptz;

-- 旧等待对局按创建时间补 20 分钟截止；已超过的会在下一次清理时自动销毁
update public.pvp_matches
   set wait_deadline = created_at + interval '20 minutes'
 where status = 'waiting'
   and wait_deadline is null;

-- 2. 过期清理 ---------------------------------------------------------------
create or replace function public.pvp_waiting_expire_all()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_match public.pvp_matches%rowtype;
  v_out jsonb := '[]'::jsonb;
begin
  for v_match in
    select * from public.pvp_matches
     where status = 'waiting'
       and wait_deadline is not null
       and wait_deadline <= now()
     for update
  loop
    update public.pvp_matches
       set status = 'cancelled',
           phase = 'done',
           public_state = coalesce(public_state, '{}'::jsonb) || jsonb_build_object(
             'reason', 'waiting_timeout',
             'cancelled_at', now()
           ),
           teams = '{"A": [], "B": []}'::jsonb,
           referee = null,
           wait_deadline = null,
           deadline = null,
           version = version + 1,
           updated_at = now()
     where id = v_match.id
     returning * into v_match;

    update public.pvp_invites
       set status = 'expired'
     where match_id = v_match.id
       and status = 'pending';

    v_out := v_out || jsonb_build_array(to_jsonb(v_match));
  end loop;

  return jsonb_build_object('ok', true, 'expired', v_out, 'server_now', now());
end;
$$;

-- 3. 对局读取：先清理过期，再返回单局 + 服务端时间 -------------------------
create or replace function public.pvp_match_get(p_match text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_match jsonb;
begin
  perform public.pvp_waiting_expire_all();
  select to_jsonb(m) into v_match from public.pvp_matches m where m.id = p_match;
  return jsonb_build_object('match', v_match, 'server_now', now());
end;
$$;

-- 4. 创建：写入 20 分钟等待截止时间 ----------------------------------------
create or replace function public.pvp_match_create(p_name text, p_mode text default 'ranked')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me text := public.sdj_pvp_username();
  v_role text := public.sdj_pvp_role();
  v_id text;
  v_name text := btrim(coalesce(p_name, ''));
  v_mode text := case when p_mode = 'casual' then 'casual' else 'ranked' end;
  v_teams jsonb;
  v_match public.pvp_matches%rowtype;
begin
  if v_me = '' then raise exception '未登录'; end if;
  if v_name = '' then raise exception '对局名称不能为空'; end if;
  if v_role not in ('player', 'contractor', 'admin') then raise exception '当前身份不能创建对局'; end if;

  perform public.pvp_waiting_expire_all();

  v_id := 'pvp_' || replace(gen_random_uuid()::text, '-', '');

  if v_role = 'admin' then
    v_teams := '{"A": [], "B": []}'::jsonb;
  else
    v_teams := jsonb_build_object(
      'A', jsonb_build_array(jsonb_build_object(
        'username', v_me,
        'name', public.sdj_pvp_display_name(v_me),
        'role', v_role
      )),
      'B', '[]'::jsonb
    );
  end if;

  insert into public.pvp_matches (id, name, mode, creator, teams, wait_deadline)
  values (v_id, v_name, v_mode, v_me, v_teams, now() + interval '20 minutes')
  returning * into v_match;

  return to_jsonb(v_match) || jsonb_build_object('server_now', now());
end;
$$;

-- 5. 大厅列表：先清理过期 ------------------------------------------------
create or replace function public.pvp_match_list(p_mode text default null)
returns setof public.pvp_matches
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.pvp_waiting_expire_all();
  return query
    select * from public.pvp_matches
     where status in ('waiting', 'playing')
       and (p_mode is null or mode = p_mode)
     order by created_at desc
     limit 50;
end;
$$;

-- 6. 主动退出等待对局 ------------------------------------------------------
create or replace function public.pvp_match_leave(p_match text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me text := public.sdj_pvp_username();
  v_match public.pvp_matches%rowtype;
  v_team text;
  v_teams jsonb;
  v_members jsonb;
  v_referee text;
  v_phase text;
  v_total int;
  v_complete boolean;
begin
  if v_me = '' then raise exception '未登录'; end if;

  select * into v_match from public.pvp_matches where id = p_match for update;
  if not found then raise exception '对局不存在'; end if;
  if v_match.status <> 'waiting' then raise exception '对局已开始，无法退出'; end if;

  if v_match.creator = v_me then
    update public.pvp_matches
       set status = 'cancelled',
           phase = 'done',
           public_state = coalesce(public_state, '{}'::jsonb) || jsonb_build_object(
             'reason', 'creator_left',
             'cancelled_at', now()
           ),
           teams = '{"A": [], "B": []}'::jsonb,
           referee = null,
           wait_deadline = null,
           deadline = null,
           version = version + 1,
           updated_at = now()
     where id = v_match.id
     returning * into v_match;

    update public.pvp_invites set status = 'expired'
     where match_id = v_match.id and status = 'pending';

    return jsonb_build_object(
      'ok', true, 'left', true, 'cancelled', true, 'reason', 'creator_left',
      'match', to_jsonb(v_match), 'server_now', now()
    );
  end if;

  v_team := public.sdj_pvp_member_team(v_match.id, v_me);
  if v_team = '' then raise exception '你不在该对局中'; end if;

  select coalesce(jsonb_agg(e), '[]'::jsonb) into v_members
    from jsonb_array_elements(coalesce(v_match.teams->v_team, '[]'::jsonb)) e
   where e->>'username' <> v_me;

  v_teams := jsonb_set(coalesce(v_match.teams, '{"A": [], "B": []}'::jsonb), array[v_team], v_members, true);
  v_referee := case when v_match.referee = v_me then null else v_match.referee end;
  v_total := jsonb_array_length(coalesce(v_teams->'A', '[]'::jsonb)) + jsonb_array_length(coalesce(v_teams->'B', '[]'::jsonb));
  v_complete := exists (select 1 from jsonb_array_elements(coalesce(v_teams->'A', '[]'::jsonb)) e where e->>'role' = 'player')
             and exists (select 1 from jsonb_array_elements(coalesce(v_teams->'A', '[]'::jsonb)) e where e->>'role' = 'contractor')
             and exists (select 1 from jsonb_array_elements(coalesce(v_teams->'B', '[]'::jsonb)) e where e->>'role' = 'player')
             and exists (select 1 from jsonb_array_elements(coalesce(v_teams->'B', '[]'::jsonb)) e where e->>'role' = 'contractor');
  v_phase := case
    when v_referee is null then 'referee'
    when v_total >= 4 and v_complete then 'opponent'
    else 'partner'
  end;

  update public.pvp_matches
     set teams = v_teams,
         referee = v_referee,
         phase = v_phase,
         version = version + 1,
         updated_at = now()
   where id = v_match.id
   returning * into v_match;

  update public.pvp_invites set status = 'expired'
   where match_id = v_match.id and status = 'pending'
     and (from_user = v_me or to_user = v_me);

  return jsonb_build_object(
    'ok', true, 'left', true, 'cancelled', false, 'reason', '',
    'match', to_jsonb(v_match), 'server_now', now()
  );
end;
$$;

-- 7. 触发器：开始/邀请时阻止已过期对局 --------------------------------
create or replace function public.pvp_waiting_guard_match()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.status = 'waiting' and new.status = 'playing' then
    if old.wait_deadline is not null and old.wait_deadline <= now() then
      raise exception '对局已超20分钟未开始，已自动销毁';
    end if;
    new.wait_deadline := null;
  end if;
  return new;
end;
$$;

drop trigger if exists pvp_waiting_guard_match_trg on public.pvp_matches;
create trigger pvp_waiting_guard_match_trg
before update of status on public.pvp_matches
for each row execute function public.pvp_waiting_guard_match();

create or replace function public.pvp_waiting_guard_invite()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
  v_deadline timestamptz;
begin
  select status, wait_deadline into v_status, v_deadline
    from public.pvp_matches where id = new.match_id;
  if v_status = 'waiting' and v_deadline is not null and v_deadline <= now() then
    raise exception '对局已超20分钟未开始，已自动销毁';
  end if;
  return new;
end;
$$;

drop trigger if exists pvp_waiting_guard_invite_trg on public.pvp_invites;
create trigger pvp_waiting_guard_invite_trg
before insert or update of status on public.pvp_invites
for each row execute function public.pvp_waiting_guard_invite();

-- 8. 权限 ----------------------------------------------------------------
revoke all on function public.pvp_waiting_expire_all() from public;
revoke all on function public.pvp_match_get(text) from public;
revoke all on function public.pvp_match_leave(text) from public;

grant execute on function public.pvp_waiting_expire_all() to authenticated;
grant execute on function public.pvp_match_get(text) to authenticated;
grant execute on function public.pvp_match_leave(text) to authenticated;
grant execute on function public.pvp_match_create(text, text) to authenticated;
grant execute on function public.pvp_match_list(text) to authenticated;

commit;
