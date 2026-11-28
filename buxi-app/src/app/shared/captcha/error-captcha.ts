// Supabase rechazó el token de Turnstile. No es culpa de quien escribe: su
// correo y su contraseña ni siquiera se llegaron a revisar.
export function esErrorDeCaptcha(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  return e?.code === 'captcha_failed' || /captcha/i.test(e?.message || '');
}

export const MENSAJE_CAPTCHA =
  'No pudimos completar la verificación de seguridad. Esperá a que la casilla diga que está lista y probá de nuevo; si sigue, avisanos.';
