-- BOLSA WORLD: importar compras manuales de Kraken y vigilarlas como lotes del bot.
-- Ejecutar en Supabase > SQL Editor antes de desplegar la Edge Function.
alter table public.kraken_autobuy_log add column if not exists external_trade_id text;
create unique index if not exists kraken_autobuy_log_external_trade_id_uidx
  on public.kraken_autobuy_log (external_trade_id) where external_trade_id is not null;

-- Objetivo solicitado: +15 % configurado para criptomonedas EUR.
update public.kraken_autobuy_config set sell_pct = 15, updated_at = now() where id = 1;
