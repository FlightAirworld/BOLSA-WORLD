-- Historial del valor de la cartera para la gráfica en tiempo real (ya aplicado en Supabase).
-- La tabla kraken_equity (ts, total_eur, eur_cash) la rellena la función kraken-portfolio.
create index if not exists kraken_equity_ts on public.kraken_equity (ts desc);
alter publication supabase_realtime add table public.kraken_equity;
-- pg_cron 'kraken-equity-snapshot' (*/5 * * * *) llama a kraken-portfolio con x-cron-secret para guardar puntos con el panel cerrado.
