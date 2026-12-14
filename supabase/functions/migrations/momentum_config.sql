-- Configuración de la compra automática por momentum (función momentum-buy).
-- momentum_enabled: interruptor (true = activa). momentum_eur: importe por compra en €. momentum_max_day: compras máximas al día.
alter table public.kraken_autobuy_config
  add column if not exists momentum_enabled boolean not null default true,
  add column if not exists momentum_eur numeric not null default 5,
  add column if not exists momentum_max_day integer not null default 4;

-- Valores actuales elegidos: 10 € por compra y máximo 2 al día.
update public.kraken_autobuy_config set momentum_eur = 10, momentum_max_day = 2 where id = 1;

-- Tarea programada (cada minuto): se creó copiando la de kraken-autobuy-sell con la URL de momentum-buy.
-- Lleva la cabecera x-cron-secret, por eso no se incluye aquí.
