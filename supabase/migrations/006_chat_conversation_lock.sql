-- Migration 006: Prevent duplicate open chat conversations under rapid double-tab race
-- Idempotent and safe: preserves all existing conversations and messages.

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

  -- Serialize first-message creation per customer so 2 simultaneous tabs never create 2 open threads.
  perform pg_advisory_xact_lock(hashtextextended(v_uid::text, 202701));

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
