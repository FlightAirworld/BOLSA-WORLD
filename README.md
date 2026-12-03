# BOLSA-WORLD
Panel personal para Kraken, conservando el seguimiento de anotaciones de Telegram.

## Cambios de esta versión
- Retira la cartera virtual de 10.000 €, las operaciones ficticias, el reinicio del simulador y el trading automático simulado.
- Elimina las pestañas de práctica, estrategia y órdenes simuladas.
- Conserva la lectura de posiciones anotadas desde Telegram (`/compre` y `/vendi`) mediante la función existente `bot-positions`.
- Telegram se presenta como registro/seguimiento y no ejecuta órdenes.
- Kraken: lectura de saldos con la Edge Function `kraken-portfolio` (solo `/Balance`, JWT + UID propietario). Claves en Secrets de Supabase: `KRAKEN_API_KEY` y `KRAKEN_API_SECRET` (clave API solo con permiso «Query Funds»).
- Trade Republic: retirado del panel. La tabla `tr_transactions` de Supabase se conserva sin usar.
- No se borran tablas, datos ni funciones de Telegram en Supabase.
- La compra automática de Kraken opera en real (ver abajo). No existe modo simulación.


## Acceso privado (versión con login)
- El panel ahora exige inicio de sesión con Supabase Auth.
- Solo acepta el UID propietario configurado y el correo asociado.
- Las llamadas a `bot-positions` envían el access token JWT de la sesión.
- El navegador usa únicamente la clave publishable; nunca contiene `service_role`.
- Para entrar, la cuenta debe tener una contraseña configurada en Supabase Auth.
- La función `bot-positions` debe estar desplegada con verificación JWT activada y la comprobación del UID propietario.
- Esta pantalla protege la interfaz; la autorización real de los datos permanece en la Edge Function y en los permisos/RLS de Supabase.

## Recuperación de contraseña
- El enlace de recuperación de Supabase activa el evento `PASSWORD_RECOVERY`.
- La aplicación muestra un formulario dedicado para nueva contraseña y confirmación.
- Se valida de nuevo el UID y el correo propietario antes de llamar a `supabase.auth.updateUser`.
- Tras actualizar la clave, se cierra la sesión de recuperación y se vuelve al formulario de inicio de sesión.
- En Supabase Auth > URL Configuration, la URL de redirección permitida debe incluir el dominio publicado, por ejemplo `https://bolsa-world.onrender.com/**`.

## Compra automática en Kraken (REAL)
Función `kraken-autobuy`, ejecutada cada hora por `pg_cron` (minuto 5). Opera en real, sin modo simulación.

- **Universo**: todas las criptomonedas con par `XXXEUR` online en Kraken, excluidas stablecoins, divisas y acciones tokenizadas. Filtro de liquidez: volumen 24 h ≥ `min_volume_eur` (2.000 € por defecto; 0 = sin filtro) y diferencial compra/venta ≤ 3 %.
- **Compra**: cuando el precio cae `dip_pct` % (20) desde su máximo de 30 días, compra `dip_eur` € a mercado. Espera `dip_cooldown_days` días antes de repetir en la misma moneda.
- **Venta**: solo lo que compró el bot (tabla `kraken_autobuy_log`), cuando el precio sube `sell_pct` % (25) sobre el precio de compra de ese lote.
- **Telegram**: aviso de cada compra y venta con saldo en EUR y valor total de la cuenta; también errores y falta de saldo.
- **Pausa**: botón en el panel (`enabled` en `kraken_autobuy_config`).
- Los máximos de 30 días se guardan en `kraken_high30` y se refrescan poco a poco para respetar el límite de la API.
- Nunca cancela ni retira. Solo llama a `Balance` y `AddOrder`.

Topes duros en el código (no se pueden superar desde la base de datos): 25 €/orden, 50 €/día, 300 €/mes. Los topes configurables (`max_order_eur`, `max_day_eur`, `max_month_eur`) pueden ser menores.

### Puesta en marcha
1. **SQL**: ejecuta `supabase/functions/migrations/kraken_autobuy.sql` en Supabase > SQL Editor.
2. **Clave API nueva** en Kraken (Settings > API) con solo: Query Funds, Query Open Orders & Trades, Create & Modify Orders. Sin retiros. No reutilices la clave de solo lectura.
3. **Secrets** de Supabase: `KRAKEN_TRADE_KEY`, `KRAKEN_TRADE_SECRET`, `AUTOBUY_CRON_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.
4. **Desplegar**: `supabase functions deploy kraken-autobuy --no-verify-jwt` (la función se autentica sola: cabecera `x-cron-secret` o JWT del propietario).
5. **Programar** (SQL; sustituye el secreto):
```sql
select cron.schedule('kraken-autobuy', '5 * * * *', $$
  select net.http_post(
    url := 'https://fhdhylystuhpzifxorer.supabase.co/functions/v1/kraken-autobuy',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret','TU_AUTOBUY_CRON_SECRET'),
    body := '{}'::jsonb) $$);
```
6. **Comprobar sin operar**: llamar a la función con cuerpo `{"ping": true}` envía un aviso a Telegram con el saldo, rellena la caché de máximos y no opera.
7. Activar desde el panel.
