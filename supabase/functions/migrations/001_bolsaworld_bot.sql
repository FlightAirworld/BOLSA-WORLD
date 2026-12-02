-- BOLSA WORLD · programación del aviso (cron). No crea tablas: el bot usa las que ya existen
-- (planned_positions, signal_state y bw_config). Seguro de ejecutar varias veces.
-- El secreto se lee de bw_config (clave cron_secret) cuando se lanza el trabajo: no aparece escrito aquí.
select cron.alter_job(
  (select jobid from cron.job where jobname = 'bolsa-world-signal-alerts'),
  command := $job$ select net.http_post(
    url := 'https://fhdhylystuhpzifxorer.supabase.co/functions/v1/signal-alerts',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',(select value from public.bw_config where key = 'cron_secret')),
    body := '{}'::jsonb
  ) $job$
);
