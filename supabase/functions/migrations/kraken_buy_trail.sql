-- Stop de compra (kraken-autobuy v28): marca monedas que cayeron dip_pct % y espera el rebote.
-- Idempotente: se puede ejecutar varias veces sin romper nada.
-- Refleja el esquema que hay ahora mismo en producción (Supabase, proyecto BOLSA-WORLD).

-- 1) Configuración: % de rebote desde el mínimo para comprar (0 = desactivado, compra nada más caer).
alter table public.kraken_autobuy_config
  add column if not exists buy_trail_pct numeric not null default 0;

-- Stop dinámico de venta y caída configurable (por si la base se crea desde cero con las migraciones del repo).
alter table public.kraken_autobuy_config
  add column if not exists trail_pct numeric not null default 3;
alter table public.kraken_autobuy_config
  add column if not exists dip_pct numeric not null default 10;

-- 2) Log: máximo alcanzado por un lote tras superar el objetivo (stop dinámico de venta).
alter table public.kraken_autobuy_log
  add column if not exists peak_price numeric;

-- 3) Monedas marcadas por el stop de compra.
create table if not exists public.kraken_buy_watch (
  pair        text primary key,
  low         numeric not null,
  armed_at    timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Solo la función (service_role) la usa; RLS activada sin políticas = nadie más puede leerla.
alter table public.kraken_buy_watch enable row level security;

-- Valores usados actualmente (ajústalos desde la web si quieres otros):
--   update public.kraken_autobuy_config set dip_pct = 40, buy_trail_pct = 3, trail_pct = 5, sell_pct = 15 where id = 1;
