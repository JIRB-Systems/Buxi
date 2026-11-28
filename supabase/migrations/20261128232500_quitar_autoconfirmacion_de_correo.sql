-- Deshace 20260817170000. El disparador confirmaba el correo de cualquier
-- registro con created_by_admin = 'true' en sus metadatos, y esos metadatos los
-- elige quien se registra: un registro público podía saltarse la confirmación.
--
-- Ya nadie lo necesita: las cuentas que crea un administrador nacen confirmadas
-- desde el servidor (crear-cuenta y aprobar-solicitud usan email_confirm).
--
-- Ejecutado a mano en el editor SQL el 2026-11-28; es idempotente.
drop trigger if exists trg_autoconfirm_admin_created_user on auth.users;
drop function if exists public.autoconfirm_admin_created_user();
