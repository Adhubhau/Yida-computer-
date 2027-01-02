-- Migration 005: AI + Human Live Chat Handover System (masked customer view + atomic mode lock)
-- Safe, idempotent migration. Preserves all existing tables and data.
-- Customer NEVER receives whether a reply came from 'ai' or 'admin' (masked as 'expert' in RPC).

-- 1. Conversations table
create table if not exists public.chat_conversations (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references auth.users(id) on delete cascade,
  customer_name text not null default 'Customer' check (char_length(customer_name) <= 100),
  customer_phone text not null default '' check (char_length(customer_phone) <= 20),
  status text not null default 'open' check (status in ('open', 'closed')),
  chat_mode text not null default 'AI_ACTIVE' check (chat_mode in ('AI_ACTIVE', 'HUMAN_ACTIVE', 'CLOSED')),
  mode_version integer not null default 1 check (mode_version >= 1),
  assigned_admin uuid references auth.users(id) on delete set null,
  unread_for_admin integer not null default 0 check (unread_for_admin >= 0),
  last_message_preview text not null default '' check (char_length(last_message_preview) <= 180),
  last_message_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_chat_conv_customer on public.chat_conversations(customer_id, updated_at desc);
create index if not exists idx_chat_conv_last_msg on public.chat_conversations(last_message_at desc);
create index if not exists idx_chat_conv_mode on public.chat_conversations(chat_mode);

-- 2. Messages table
create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.chat_conversations(id) on delete cascade,
  sender_type text not null check (sender_type in ('customer', 'ai', 'admin')),
  message text not null check (char_length(message) >= 1 and char_length(message) <= 2000),
  client_msg_id text not null default '' check (char_length(client_msg_id) <= 80),
  read_status boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_chat_msg_conv_created on public.chat_messages(conversation_id, created_at asc);
create unique index if not exists idx_chat_msg_client_dedup
  on public.chat_messages(conversation_id, client_msg_id)
  where client_msg_id <> '';

-- 3. Strict RLS & Privileges
-- Customers can read ONLY their own conversation row (via Realtime too for instant refresh triggers),
-- and CANNOT directly read chat_messages (prevents leaking raw sender_type 'ai' vs 'admin'!).
-- Customers read masked messages strictly through public.get_customer_chat_messages().
alter table public.chat_conversations enable row level security;
alter table public.chat_messages enable row level security;

revoke all on table public.chat_conversations from public, anon, authenticated;
grant select on table public.chat_conversations to authenticated;

revoke all on table public.chat_messages from public, anon, authenticated;
grant select on table public.chat_messages to authenticated;

drop policy if exists chat_conv_select_own_or_admin on public.chat_conversations;
create policy chat_conv_select_own_or_admin
  on public.chat_conversations for select to authenticated
  using ((select auth.uid()) = customer_id or private.is_admin());

drop policy if exists chat_msg_select_admin_only on public.chat_messages;
create policy chat_msg_select_admin_only
  on public.chat_messages for select to authenticated
  using (private.is_admin());

-- 4. Realtime publication (safe idempotent check)
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_conversations'
  ) then
    alter publication supabase_realtime add table public.chat_conversations;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_messages'
  ) then
    alter publication supabase_realtime add table public.chat_messages;
  end if;
end $$;

-- 5. Customer RPC: get existing open conversation or create a new one (always AI_ACTIVE by default)
create or replace function public.start_or_get_chat_conversation(
  p_customer_name text default '',
  p_customer_phone text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_conv public.chat_conversations;
  v_name text := left(coalesce(nullif(trim(p_customer_name), ''), ''), 100);
  v_phone text := left(regexp_replace(coalesce(p_customer_phone, ''), '[^\d+\-\s]', '', 'g'), 20);
  v_profile_name text;
  v_profile_phone text;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  select * into v_conv
    from public.chat_conversations
    where customer_id = v_uid and status = 'open'
    order by last_message_at desc
    limit 1;

  if found then
    if (v_name <> '' and v_name <> v_conv.customer_name)
       or (v_phone <> '' and v_phone <> v_conv.customer_phone) then
      update public.chat_conversations
        set customer_name = case when v_name <> '' then v_name else customer_name end,
            customer_phone = case when v_phone <> '' then v_phone else customer_phone end,
            updated_at = now()
        where id = v_conv.id
        returning * into v_conv;
    end if;
  else
    select nullif(trim(c.name), ''), nullif(trim(c.phone), '')
      into v_profile_name, v_profile_phone
      from public.customers c
      where c.id = v_uid;

    insert into public.chat_conversations (
      customer_id, customer_name, customer_phone, status, chat_mode, mode_version
    ) values (
      v_uid,
      left(coalesce(nullif(v_name, ''), v_profile_name, 'Customer'), 100),
      left(coalesce(nullif(v_phone, ''), v_profile_phone, ''), 20),
      'open', 'AI_ACTIVE', 1
    )
    returning * into v_conv;
  end if;

  -- Return ONLY neutral fields to customer (never expose chat_mode or assigned_admin!)
  return jsonb_build_object(
    'id', v_conv.id,
    'customerName', v_conv.customer_name,
    'customerPhone', v_conv.customer_phone,
    'status', v_conv.status,
    'lastMessageAt', v_conv.last_message_at,
    'updatedAt', v_conv.updated_at
  );
end;
$$;

revoke all on function public.start_or_get_chat_conversation(text, text) from public, anon;
grant execute on function public.start_or_get_chat_conversation(text, text) to authenticated;

-- 6. Customer RPC: read messages with masked sender ('customer' vs 'expert' — NEVER leaks AI vs Human!)
create or replace function public.get_customer_chat_messages(p_conversation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_conv public.chat_conversations;
  v_msgs jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  select * into v_conv from public.chat_conversations where id = p_conversation_id;
  if not found or (v_conv.customer_id <> v_uid and not private.is_admin()) then
    raise exception 'Conversation not found.';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id,
    'sender', case when m.sender_type = 'customer' then 'customer' else 'expert' end,
    'message', m.message,
    'createdAt', m.created_at
  ) order by m.created_at asc), '[]'::jsonb)
    into v_msgs
    from (
      select id, sender_type, message, created_at
      from public.chat_messages
      where conversation_id = p_conversation_id
      order by created_at asc
      limit 150
    ) m;

  return jsonb_build_object(
    'conversationId', v_conv.id,
    'status', v_conv.status,
    'messages', v_msgs
  );
end;
$$;

revoke all on function public.get_customer_chat_messages(uuid) from public, anon;
grant execute on function public.get_customer_chat_messages(uuid) to authenticated;

-- 7. Customer RPC: send message (deduplicated via client_msg_id; triggers Realtime update)
create or replace function public.send_customer_chat_message(
  p_conversation_id uuid,
  p_message text,
  p_client_msg_id text default '',
  p_customer_name text default '',
  p_customer_phone text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_conv public.chat_conversations;
  v_msg_text text := left(trim(coalesce(p_message, '')), 2000);
  v_dedup text := left(trim(coalesce(p_client_msg_id, '')), 80);
  v_name text := left(trim(coalesce(p_customer_name, '')), 100);
  v_phone text := left(regexp_replace(coalesce(p_customer_phone, ''), '[^\d+\-\s]', '', 'g'), 20);
  v_msg_id uuid;
  v_now timestamptz := now();
begin
  if v_uid is null then raise exception 'Authentication required.'; end if;
  if v_msg_text = '' then raise exception 'Message cannot be empty.'; end if;

  select * into v_conv from public.chat_conversations where id = p_conversation_id for update;
  if not found or v_conv.customer_id <> v_uid then
    raise exception 'Conversation not found.';
  end if;

  -- If conversation was previously closed, reopen cleanly in AI_ACTIVE mode
  if v_conv.status = 'closed' or v_conv.chat_mode = 'CLOSED' then
    update public.chat_conversations
      set status = 'open',
          chat_mode = 'AI_ACTIVE',
          mode_version = mode_version + 1,
          updated_at = v_now
      where id = p_conversation_id
      returning * into v_conv;
  end if;

  -- Idempotent dedup
  if v_dedup <> '' then
    select id into v_msg_id
      from public.chat_messages
      where conversation_id = p_conversation_id and client_msg_id = v_dedup
      limit 1;
  end if;

  if v_msg_id is null then
    insert into public.chat_messages (conversation_id, sender_type, message, client_msg_id, read_status, created_at)
      values (p_conversation_id, 'customer', v_msg_text, v_dedup, false, v_now)
      returning id into v_msg_id;

    update public.chat_conversations
      set customer_name = case when v_name <> '' then v_name else customer_name end,
          customer_phone = case when v_phone <> '' then v_phone else customer_phone end,
          unread_for_admin = unread_for_admin + 1,
          last_message_preview = left(v_msg_text, 160),
          last_message_at = v_now,
          updated_at = v_now
      where id = p_conversation_id
      returning * into v_conv;
  end if;

  -- Return ONLY neutral status (never expose chat_mode to browser!)
  return jsonb_build_object(
    'ok', true,
    'messageId', v_msg_id,
    'conversationId', v_conv.id,
    'status', v_conv.status
  );
end;
$$;

revoke all on function public.send_customer_chat_message(uuid, text, text, text, text) from public, anon;
grant execute on function public.send_customer_chat_message(uuid, text, text, text, text) to authenticated;

-- 8. Admin RPC: atomic mode switch (AI_ACTIVE / HUMAN_ACTIVE / CLOSED)
create or replace function public.admin_set_chat_mode(
  p_conversation_id uuid,
  p_mode text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin_uid uuid := (select auth.uid());
  v_conv public.chat_conversations;
  v_next_status text;
  v_now timestamptz := now();
begin
  if not private.is_admin() then raise exception 'Admin authorization required.'; end if;
  if p_mode not in ('AI_ACTIVE', 'HUMAN_ACTIVE', 'CLOSED') then
    raise exception 'Invalid chat mode.';
  end if;

  select * into v_conv from public.chat_conversations where id = p_conversation_id for update;
  if not found then raise exception 'Conversation not found.'; end if;

  v_next_status := case when p_mode = 'CLOSED' then 'closed' else 'open' end;

  update public.chat_conversations
    set chat_mode = p_mode,
        status = v_next_status,
        assigned_admin = case when p_mode = 'HUMAN_ACTIVE' then v_admin_uid when p_mode = 'AI_ACTIVE' then null else assigned_admin end,
        mode_version = mode_version + 1,
        unread_for_admin = case when p_mode in ('HUMAN_ACTIVE', 'CLOSED') then 0 else unread_for_admin end,
        updated_at = v_now
    where id = p_conversation_id
    returning * into v_conv;

  return jsonb_build_object(
    'id', v_conv.id,
    'chatMode', v_conv.chat_mode,
    'status', v_conv.status,
    'modeVersion', v_conv.mode_version,
    'assignedAdmin', v_conv.assigned_admin
  );
end;
$$;

revoke all on function public.admin_set_chat_mode(uuid, text) from public, anon;
grant execute on function public.admin_set_chat_mode(uuid, text) to authenticated;

-- 9. Admin RPC: send manual owner reply (automatically switches to HUMAN_ACTIVE atomically)
create or replace function public.admin_send_chat_message(
  p_conversation_id uuid,
  p_message text,
  p_client_msg_id text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin_uid uuid := (select auth.uid());
  v_conv public.chat_conversations;
  v_msg_text text := left(trim(coalesce(p_message, '')), 2000);
  v_dedup text := left(trim(coalesce(p_client_msg_id, '')), 80);
  v_msg_id uuid;
  v_now timestamptz := now();
begin
  if not private.is_admin() then raise exception 'Admin authorization required.'; end if;
  if v_msg_text = '' then raise exception 'Message cannot be empty.'; end if;

  select * into v_conv from public.chat_conversations where id = p_conversation_id for update;
  if not found then raise exception 'Conversation not found.'; end if;
  if v_conv.chat_mode = 'CLOSED' then
    raise exception 'Cannot send reply to a closed conversation. Resume AI or Take Over first.';
  end if;

  if v_dedup <> '' then
    select id into v_msg_id
      from public.chat_messages
      where conversation_id = p_conversation_id and client_msg_id = v_dedup
      limit 1;
  end if;

  if v_msg_id is null then
    insert into public.chat_messages (conversation_id, sender_type, message, client_msg_id, read_status, created_at)
      values (p_conversation_id, 'admin', v_msg_text, v_dedup, true, v_now)
      returning id into v_msg_id;

    update public.chat_messages
      set read_status = true
      where conversation_id = p_conversation_id and sender_type = 'customer' and read_status = false;

    update public.chat_conversations
      set chat_mode = 'HUMAN_ACTIVE',
          status = 'open',
          assigned_admin = v_admin_uid,
          mode_version = case when chat_mode <> 'HUMAN_ACTIVE' then mode_version + 1 else mode_version end,
          unread_for_admin = 0,
          last_message_preview = left(v_msg_text, 160),
          last_message_at = v_now,
          updated_at = v_now
      where id = p_conversation_id
      returning * into v_conv;
  end if;

  return jsonb_build_object(
    'ok', true,
    'messageId', v_msg_id,
    'chatMode', v_conv.chat_mode,
    'modeVersion', v_conv.mode_version
  );
end;
$$;

revoke all on function public.admin_send_chat_message(uuid, text, text) from public, anon;
grant execute on function public.admin_send_chat_message(uuid, text, text) to authenticated;

-- 10. Admin RPC: mark customer messages as read
create or replace function public.admin_mark_chat_read(p_conversation_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.is_admin() then raise exception 'Admin authorization required.'; end if;
  update public.chat_messages
    set read_status = true
    where conversation_id = p_conversation_id and sender_type = 'customer' and read_status = false;
  update public.chat_conversations
    set unread_for_admin = 0, updated_at = now()
    where id = p_conversation_id and unread_for_admin > 0;
  return true;
end;
$$;

revoke all on function public.admin_mark_chat_read(uuid) from public, anon;
grant execute on function public.admin_mark_chat_read(uuid) to authenticated;

-- 11. SERVICE_ROLE-ONLY RPC: atomic AI reply save (called ONLY by ai-advisor Edge Function).
--     Locks conversation row FOR UPDATE and discards stale AI reply if owner took over mid-flight!
create or replace function public.save_ai_chat_reply(
  p_conversation_id uuid,
  p_expected_mode_version integer,
  p_message text,
  p_client_msg_id text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv public.chat_conversations;
  v_msg_text text := left(trim(coalesce(p_message, '')), 2000);
  v_dedup text := left(trim(coalesce(p_client_msg_id, '')), 80);
  v_msg_id uuid;
  v_now timestamptz := now();
begin
  if v_msg_text = '' then
    return jsonb_build_object('saved', false, 'reason', 'empty_message');
  end if;

  select * into v_conv from public.chat_conversations where id = p_conversation_id for update;
  if not found then
    return jsonb_build_object('saved', false, 'reason', 'not_found');
  end if;

  if v_conv.chat_mode <> 'AI_ACTIVE' or v_conv.status <> 'open' then
    return jsonb_build_object('saved', false, 'reason', 'mode_blocked', 'chatMode', v_conv.chat_mode);
  end if;

  if p_expected_mode_version is not null and v_conv.mode_version <> p_expected_mode_version then
    return jsonb_build_object('saved', false, 'reason', 'mode_version_changed');
  end if;

  if v_dedup <> '' then
    select id into v_msg_id
      from public.chat_messages
      where conversation_id = p_conversation_id and client_msg_id = v_dedup
      limit 1;
  end if;

  if v_msg_id is null then
    insert into public.chat_messages (conversation_id, sender_type, message, client_msg_id, read_status, created_at)
      values (p_conversation_id, 'ai', v_msg_text, v_dedup, true, v_now)
      returning id into v_msg_id;

    update public.chat_conversations
      set last_message_preview = left(v_msg_text, 160),
          last_message_at = v_now,
          updated_at = v_now
      where id = p_conversation_id;
  end if;

  return jsonb_build_object('saved', true, 'messageId', v_msg_id);
end;
$$;

revoke all on function public.save_ai_chat_reply(uuid, integer, text, text) from public, anon, authenticated;
grant execute on function public.save_ai_chat_reply(uuid, integer, text, text) to service_role;
