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
Función `kraken-autobuy`, ejecutada por `pg_cron`. Las órdenes son reales cuando `enabled = true`; esta actualización no activa el bot.

- **Universo cripto**: pares `XXXEUR` online en Kraken, excluidas stablecoins, divisas y acciones tokenizadas. Se mantienen los filtros de liquidez y diferencial.
- **Referencia**: máximo de las últimas 30 velas diarias completas almacenado en `kraken_high30`. No se permite comprar si el dato tiene más de 36 horas.
- **Compras escalonadas por ciclo**: `dip_eur` representa el presupuesto TOTAL del ciclo y se reparte en 40 % al −20 %, 30 % al −25 % y 30 % al −30 % desde el mismo máximo de referencia. El máximo queda congelado en `reference_high` al comenzar el ciclo. Cada tramo solo puede ejecutarse una vez por ciclo.
- **Venta cripto**: cierra la posición completa que haya registrado el bot cuando el precio alcanza +25 % bruto sobre el coste medio ponderado de sus compras abiertas. Comisiones y deslizamiento reducen el beneficio neto. No vende unidades ajenas a las registradas por el bot.
- **Reinicio del ciclo**: después de cerrar la posición completa, se toma el máximo móvil de 30 días actualizado para el siguiente ciclo.
- **Acciones tokenizadas USD**: conservan su configuración y regla de compra/venta independientes.
- **DCA**: la migración pone `dca_eur = 0` para que no se mezclen compras periódicas adicionales con la estrategia escalonada.
- **Posiciones antiguas**: los lotes `dip` existentes sin `reference_high` se mantienen para su gestión de venta, pero no disparan nuevos tramos hasta cerrar la posición, evitando mezclar ciclos con referencias desconocidas.
- **Seguridad**: no se cambian credenciales ni se habilita el bot. La función mantiene sus límites duros y solo registra órdenes del propio bot.

### Actualización de esta estrategia
1. Ejecuta `supabase/functions/migrations/kraken_crypto_tiers.sql` en Supabase > SQL Editor.
2. Despliega la Edge Function `kraken-autobuy` y publica el panel actualizado.
3. Comprueba el estado con `{"ping": true}`: solo consulta saldo y refresca máximos; no compra ni vende.
4. Revisa `dip_eur`, `max_order_eur`, `max_day_eur`, `max_month_eur`, `min_reserve_eur` y `dca_eur` antes de activar.
5. La estrategia no debe considerarse validada hasta probar los cálculos, las comisiones y las ejecuciones con importes pequeños y límites conservadores.

Topes duros en el código (no se pueden superar desde la base de datos): 25 €/orden, 50 €/día, 300 €/mes. Los topes configurables (`max_order_eur`, `max_day_eur`, `max_month_eur`) pueden ser menores.

### Puesta en marcha
1. **SQL inicial** (si aún no existe el bot): ejecuta `supabase/functions/migrations/kraken_autobuy.sql`.
2. **SQL de estrategia**: ejecuta `supabase/functions/migrations/kraken_crypto_tiers.sql` en Supabase > SQL Editor.
3. **Clave API nueva** en Kraken (Settings > API) con solo: Query Funds, Query Open Orders & Trades, Create & Modify Orders. Sin retiros. No reutilices la clave de solo lectura.
4. **Secrets** de Supabase: `KRAKEN_TRADE_KEY`, `KRAKEN_TRADE_SECRET`, `AUTOBUY_CRON_SECRET`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.
5. **Desplegar**: `supabase functions deploy kraken-autobuy --no-verify-jwt` (la función se autentica sola: cabecera `x-cron-secret` o JWT del propietario).
6. **Programar** (SQL; sustituye el secreto):
```sql
select cron.schedule('kraken-autobuy', '5 * * * *', $$
  select net.http_post(
    url := 'https://fhdhylystuhpzifxorer.supabase.co/functions/v1/kraken-autobuy',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret','TU_AUTOBUY_CRON_SECRET'),
    body := '{}'::jsonb) $$);
```
7. **Comprobar sin operar**: llamar a la función con cuerpo `{"ping": true}` envía un aviso a Telegram con el saldo, rellena la caché de máximos y no opera.
8. Activar desde el panel solo después de revisar límites, saldo y resultados de pruebas.
