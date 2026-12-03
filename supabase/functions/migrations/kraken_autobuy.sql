-- Compra automática en Kraken: configuración (1 fila) y registro de órdenes.
-- Arranca PAUSADO y en SIMULACIÓN (dry_run). Ejecuta esto en Supabase > SQL Editor.
create table if not exists public.kraken_autobuy_config (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default false,          -- false = pausado
  dry_run boolean not null default true,           -- true = Kraken solo valida, no compra
  pairs text[] not null default '{XBTEUR}',        -- XBTEUR, ETHEUR, SOLEUR
  dca_eur numeric not null default 0,              -- compra periódica (0 = desactivada)
  dca_interval_days int not null default 7,
  dip_eur numeric not null default 0,              -- compra en caídas (0 = desactivada)
  dip_pct numeric not null default 10,             -- caída desde el máximo de 30 días
  dip_cooldown_days int not null default 7,
  max_order_eur numeric not null default 10,
  max_day_eur numeric not null default 20,
  max_month_eur numeric not null default 100,
  min_reserve_eur numeric not null default 0,      -- EUR que nunca se tocan
  updated_at timestamptz not null default now()
);
insert into public.kraken_autobuy_config (id) values (1) on conflict do nothing;

create table if not exists public.kraken_autobuy_log (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  pair text not null,
  rule text not null,                              -- dca | dip
  eur numeric not null,
  price numeric,
  status text not null,                            -- pending | ok | dry_run | error
  txid text,
  note text
);
create index if not exists kraken_autobuy_log_created on public.kraken_autobuy_log (created_at desc);

alter table public.kraken_autobuy_config enable row level security;
alter table public.kraken_autobuy_log enable row level security;

-- Solo el propietario puede leer; solo puede modificar la configuración. La función usa service_role.
create policy "owner read config" on public.kraken_autobuy_config for select
  using (auth.uid() = '63e9a826-84e7-4c7a-8db9-cf15dab90046'::uuid);
create policy "owner update config" on public.kraken_autobuy_config for update
  using (auth.uid() = '63e9a826-84e7-4c7a-8db9-cf15dab90046'::uuid)
  with check (auth.uid() = '63e9a826-84e7-4c7a-8db9-cf15dab90046'::uuid);
create policy "owner read log" on public.kraken_autobuy_log for select
  using (auth.uid() = '63e9a826-84e7-4c7a-8db9-cf15dab90046'::uuid);
