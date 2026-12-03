-- Compra automática en REAL (Kraken ejecuta las órdenes de verdad).
-- Ejecutar en Supabase > SQL Editor.
update public.kraken_autobuy_config
set dry_run = false, updated_at = now()
where id = 1;

select enabled, dry_run, pairs, dca_eur, dip_eur, max_order_eur, max_day_eur, max_month_eur, min_reserve_eur
from public.kraken_autobuy_config where id = 1;
