# BOLSA-WORLD · Solo criptomonedas

Panel privado para consultar la cartera de Kraken y gestionar compras/ventas automáticas de criptomonedas en pares contra EUR.

## Qué incluye
- Inicio de sesión privado con Supabase Auth.
- Cartera Kraken en EUR: solo criptomonedas y saldo EUR; no muestra xStocks, acciones tokenizadas ni activos USD.
- Gráfica del valor histórico de la cartera cripto.
- Resultado de las compras automáticas: realizado, pendiente y total.
- Bot de Kraken en mercado Spot REAL, con notificaciones de compras, ventas, saldo y errores por Telegram.
- Universo de compra: pares cripto `XXXEUR` online, excluyendo stablecoins, divisas y activos tokenizados.
- Compras escalonadas con referencia al máximo móvil de 30 días y venta de las posiciones registradas por el bot al alcanzar el porcentaje configurado.

## Seguridad y configuración
- El panel no contiene `service_role` ni claves privadas.
- Supabase Secrets requeridos para `kraken-autobuy`: `KRAKEN_TRADE_KEY`, `KRAKEN_TRADE_SECRET`, `AUTOBUY_CRON_SECRET`, `TELEGRAM_BOT_TOKEN` y `TELEGRAM_CHAT_ID`.
- La clave de Kraken debe permitir consultar fondos y crear/modificar órdenes. No concedas permiso de retirada.
- La función empieza pausada (`enabled = false`). Esta versión no activa el trading automáticamente al desplegar.

## Actualización
1. Ejecuta `supabase/functions/migrations/kraken_autobuy.sql` si las tablas aún no existen.
2. Ejecuta `supabase/functions/migrations/kraken_crypto_tiers.sql` para la estrategia escalonada.
3. Despliega `kraken-autobuy` y `kraken-portfolio`.
4. Publica el contenido web actualizado.
5. Comprueba `kraken-autobuy` con `{"ping": true}`. El ping no compra ni vende; consulta saldo, refresca máximos y manda un mensaje a Telegram.
6. Revisa límites y configuración antes de activar `enabled`.

## Importante
- La eliminación de acciones/xStocks de este paquete no borra activos ni historial de Kraken, ni elimina tablas o datos ya existentes en tu proyecto Supabase.
- El archivo ZIP solo modifica los archivos del proyecto. Para que el comportamiento cambie en producción, hay que subir los cambios al repositorio y desplegar las Edge Functions correspondientes.
