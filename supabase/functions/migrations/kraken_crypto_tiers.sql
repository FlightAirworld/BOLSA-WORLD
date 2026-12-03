-- BOLSA-WORLD · estrategia escalonada de criptomonedas (EUR).
-- Ejecutar una sola vez en Supabase > SQL Editor. No activa el bot ni envía órdenes.
-- reference_high congela el máximo de 30 días al comenzar un ciclo para que
-- los tramos -20/-25/-30 % utilicen exactamente la misma referencia.
alter table public.kraken_autobuy_log
  add column if not exists reference_high numeric;

create index if not exists kraken_autobuy_open_pair
  on public.kraken_autobuy_log (pair, sold, status);

-- Fija el objetivo de venta de cripto en +25 %; no modifica enabled,
-- presupuestos, límites, reservas ni la configuración de acciones USD.
update public.kraken_autobuy_config
set dip_pct = 20,
    sell_pct = 25,
    dca_eur = 0,
    updated_at = now()
where id = 1;
