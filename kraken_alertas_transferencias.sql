-- BOLSA-WORLD: alerta de pérdida por Telegram + registro de transferencias de ganancias.
-- Ya aplicado en Supabase el 2026-12-05. Se guarda aquí como referencia.
alter table public.kraken_autobuy_config add column if not exists loss_alert_pct numeric not null default 15;      -- 0 = sin avisos
alter table public.kraken_autobuy_config add column if not exists loss_alert_step_pct numeric not null default 10;

create table if not exists public.kraken_loss_alerts (
  pair text primary key,
  step int not null default 0,
  last_loss_pct numeric,
  alerted_at timestamptz not null default now()
);
alter table public.kraken_loss_alerts enable row level security;   -- solo la usa la función (service_role)

create table if not exists public.kraken_transfers (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  amount_eur numeric not null check (amount_eur > 0),
  status text not null default 'pending' check (status in ('pending','ok','error')),
  refid text,
  note text
);
alter table public.kraken_transfers enable row level security;
create policy "owner read transfers" on public.kraken_transfers for select
  using (auth.uid() = '63e9a826-84e7-4c7a-8db9-cf15dab90046'::uuid);

-- Cron cada 15 min (reutiliza el secreto del cron existente del bot; no se guarda aquí).
do $$
declare sec text;
begin
  select substring(command from 'x-cron-secret'',''([^'']+)''') into sec from cron.job where jobname = 'kraken-autobuy';
  if sec is null then raise exception 'No se encontró el secreto del cron kraken-autobuy'; end if;
  perform cron.unschedule('kraken-loss-alert') where exists (select 1 from cron.job where jobname = 'kraken-loss-alert');
  perform cron.schedule('kraken-loss-alert', '*/15 * * * *', format(
    $c$select net.http_post(url := 'https://fhdhylystuhpzifxorer.supabase.co/functions/v1/kraken-loss-alert', headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',%L), body := '{}'::jsonb, timeout_milliseconds := 60000)$c$, sec));
end $$;
