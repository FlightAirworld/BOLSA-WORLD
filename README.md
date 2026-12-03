# BOLSA-WORLD
Panel personal para Kraken y Trade Republic, conservando el seguimiento de anotaciones de Telegram.

## Cambios de esta versión
- Retira la cartera virtual de 10.000 €, las operaciones ficticias, el reinicio del simulador y el trading automático simulado.
- Elimina las pestañas de práctica, estrategia y órdenes simuladas.
- Conserva la lectura de posiciones anotadas desde Telegram (`/compre` y `/vendi`) mediante la función existente `bot-positions`.
- Telegram se presenta como registro/seguimiento y no ejecuta órdenes.
- Kraken: lectura de saldos con la Edge Function `kraken-portfolio` (solo `/Balance`, JWT + UID propietario). Claves en Secrets de Supabase: `KRAKEN_API_KEY` y `KRAKEN_API_SECRET` (clave API solo con permiso «Query Funds»).
- Trade Republic: importación CSV a la tabla `tr_transactions` (RLS solo propietario). No se usan integraciones no oficiales.
- No se borran tablas, datos ni funciones de Telegram en Supabase.
- No se habilitan órdenes reales hasta implementar autenticación privada, controles de riesgo y pruebas.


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

## Compra automática en Kraken (solo compra)
Función `kraken-autobuy`: compra periódica y/o compra en caídas. **Nunca vende, cancela ni retira.** Arranca pausada y en simulación.

1. **SQL**: ejecuta `supabase/migrations/kraken_autobuy.sql` en Supabase > SQL Editor.
2. **Clave API nueva** en Kraken (Settings > API) con solo: Query Funds, Query Open Orders & Trades, Create & Modify Orders. Sin retiros. Con lista de IPs si puedes, caducidad y 2FA. No reutilices la clave de solo lectura.
3. **Secrets** de Supabase: `KRAKEN_TRADE_KEY`, `KRAKEN_TRADE_SECRET`, `AUTOBUY_CRON_SECRET` (una cadena larga aleatoria).
4. **Desplegar**: `supabase functions deploy kraken-autobuy --no-verify-jwt` (la función se autentica sola: cabecera `x-cron-secret` o JWT del propietario).
5. **Programar** (SQL, cada 6 h; sustituye los valores):
```sql
select cron.schedule('kraken-autobuy', '0 */6 * * *', $$
  select net.http_post(
    url := 'https://fhdhylystuhpzifxorer.supabase.co/functions/v1/kraken-autobuy',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret','TU_AUTOBUY_CRON_SECRET'),
    body := '{}'::jsonb) $$);
```
6. **Configurar** en la tabla `kraken_autobuy_config` (p. ej. `dca_eur = 5`, `dip_eur = 5`, `pairs = '{XBTEUR}'`) y activar desde el panel.
7. **Probar en simulación** (`dry_run = true`: Kraken valida la orden pero no compra). Revisa el registro en el panel. Solo cuando todo sea correcto pon `dry_run = false`, con importes pequeños.

Topes duros en el código (no se pueden superar desde la base de datos): 25 €/orden, 50 €/día, 300 €/mes. Pares permitidos: XBTEUR, ETHEUR, SOLEUR.
