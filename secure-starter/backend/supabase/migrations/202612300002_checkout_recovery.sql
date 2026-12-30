-- Server-only lookup for recovering one order by the authenticated user's key.
-- Never return another user's order when this key is absent.
create or replace function public.recover_checkout(p_user_id uuid, p_idempotency_key uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order private.payment_orders%rowtype;
begin
  if p_user_id is null or p_idempotency_key is null then
    raise exception 'Missing authenticated user or idempotency key' using errcode = '22023';
  end if;

  select * into v_order
  from private.payment_orders
  where user_id = p_user_id and idempotency_key = p_idempotency_key;

  if not found then
    return jsonb_build_object('found', false);
  end if;

  return jsonb_build_object(
    'found', true,
    'status', v_order.status,
    'merchant_reference', v_order.merchant_reference,
    'tracking_id', v_order.tracking_id,
    'checkout_url', v_order.checkout_url,
    -- A failed state is written only after server-side provider status verification.
    'verified_terminal_failure', v_order.status = 'failed'
  );
end;
$$;

revoke all on function public.recover_checkout(uuid, uuid) from public, anon, authenticated;
grant execute on function public.recover_checkout(uuid, uuid) to service_role;
