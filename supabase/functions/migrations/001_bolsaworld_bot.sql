-- BOLSA WORLD · tablas del bot (seguras de ejecutar varias veces)
create table if not exists public.bw_positions (
  id bigserial primary key,
  symbol text not null,
  source text not null default 'manual',      -- 'manual' (/compre) o 'sim' (constancia automática)
  status text not null default 'open',        -- 'open' | 'closed'
  opened_at timestamptz not null default now(),
  buy_price numeric not null,
  units numeric not null,
  invest_eur numeric not null,
  currency text not null default 'EUR',
  closed_at timestamptz,
  close_price numeric,
  sell_alerted boolean not null default false,
  last_loss_step int not null default 0,
  target_alerted boolean not null default false
);
create index if not exists bw_positions_status_idx on public.bw_positions (status, symbol);

create table if not exists public.bw_signal_state (
  symbol text primary key,
  confirmed text,
  pending text,
  pending_count int not null default 0,
  updated_at timestamptz not null default now()
);

-- Solo las funciones (service_role) acceden; la web NO lee estas tablas directamente.
alter table public.bw_positions enable row level security;
alter table public.bw_signal_state enable row level security;

-- ------------------------------------------------------------
-- Cron: sustituye el trabajo antiguo por uno que envía el secreto.
-- Cambia PON_AQUI_TU_CRON_SECRET por el mismo valor del secreto CRON_SECRET.
-- ------------------------------------------------------------
select cron.unschedule(jobid) from cron.job where command ilike '%signal-alerts%';
select cron.schedule(
  'signal-alerts-30min',
  '0,30 7-21 * * 1-5',
  $$ select net.http_post(
       url := 'https://fhdhylystuhpzifxorer.supabase.co/functions/v1/signal-alerts',
       headers := jsonb_build_object('Content-Type','application/json','x-cron-secret','PON_AQUI_TU_CRON_SECRET'),
       body := '{}'::jsonb
     ) $$
);
