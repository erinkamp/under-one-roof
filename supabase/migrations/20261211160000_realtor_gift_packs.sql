begin;

create table public.portfolio_gift_pack_orders (
  checkout_session_id text primary key,
  buyer_id uuid not null references auth.users(id),
  issued_at timestamptz not null default now(),
  gift_codes text[] not null check (cardinality(gift_codes) = 3)
);

alter table public.portfolio_gift_pack_orders enable row level security;
revoke all on public.portfolio_gift_pack_orders from public, anon, authenticated;
grant select on public.portfolio_gift_pack_orders to service_role;
create index portfolio_gift_pack_orders_buyer_idx
  on public.portfolio_gift_pack_orders (buyer_id, issued_at desc);

create function public.fulfill_portfolio_gift_pack(checkout_session_id text, account_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  codes text[] := array[
    upper(replace(gen_random_uuid()::text, '-', '')),
    upper(replace(gen_random_uuid()::text, '-', '')),
    upper(replace(gen_random_uuid()::text, '-', ''))
  ];
begin
  insert into public.portfolio_gift_pack_orders (checkout_session_id, buyer_id, gift_codes)
  values (checkout_session_id, account_id, codes) on conflict do nothing;
  if found then
    insert into public.portfolio_gift_codes (code_hash, created_by, expires_at)
    select encode(sha256(convert_to(code, 'UTF8')), 'hex'), account_id, 'infinity'::timestamptz
    from unnest(codes) as code;
  end if;
end
$$;

revoke all on function public.fulfill_portfolio_gift_pack(text, uuid) from public, anon, authenticated;
grant execute on function public.fulfill_portfolio_gift_pack(text, uuid) to service_role;
commit;
