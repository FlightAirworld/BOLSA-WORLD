# BOLSA-WORLD
Panel personal para Kraken y Trade Republic, conservando el seguimiento de anotaciones de Telegram.

## Cambios de esta versión
- Retira la cartera virtual de 10.000 €, las operaciones ficticias, el reinicio del simulador y el trading automático simulado.
- Elimina las pestañas de práctica, estrategia y órdenes simuladas.
- Conserva la lectura de posiciones anotadas desde Telegram (`/compre` y `/vendi`) mediante la función existente `bot-positions`.
- Telegram se presenta como registro/seguimiento y no ejecuta órdenes.
- Kraken: conexión segura de backend pendiente de validar; no poner secretos en el navegador.
- Trade Republic: importación CSV pendiente; no se usan integraciones no oficiales.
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


## Acceso sin contraseña mediante enlace mágico
- El formulario ya no solicita ni almacena una contraseña.
- Envía un enlace de acceso por correo únicamente a `toniromerorodriguez@gmail.com`.
- La llamada usa `signInWithOtp` con `shouldCreateUser: false`; no crea cuentas nuevas.
- El panel comprueba tanto el UID como el correo del usuario después de iniciar sesión.
- En Supabase Authentication > Sign In / Providers > Email, mantener Email habilitado.
- En Supabase Authentication > URL Configuration, añadir el dominio publicado como Redirect URL permitido (por ejemplo `https://TU-DOMINIO/**`) y configurar el Site URL.
- Mantener desactivado `Allow new users to sign up` (según la captura aportada por el propietario).
- Si el envío devuelve límite de correos 429, configurar SMTP de Resend en Supabase antes de probar repetidamente.
- IMPORTANTE: la comprobación en el navegador solo protege la interfaz. Para que la privacidad sea real, la Edge Function `bot-positions` debe validar el JWT y rechazar cualquier UID distinto de `63e9a826-84e7-4c7a-8db9-cf15dab90046`; las tablas deben tener RLS y políticas restrictivas. Este ZIP no incluye el código de esa Edge Function ni las políticas SQL, por lo que no permite verificar esos controles del servidor.
