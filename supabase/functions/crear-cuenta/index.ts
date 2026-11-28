// Crea la cuenta de un chofer o de otro administrador, EN NOMBRE del admin de
// la empresa.
//
// Antes lo hacía el navegador con un signUp común. Desde que Supabase Auth
// exige el captcha, ese signUp se rechaza (captcha_failed): un panel no tiene
// por qué mostrarle un captcha a alguien que ya inició sesión. Además, la
// cuenta y el rol eran dos pasos sueltos: si fallaba el segundo quedaba una
// cuenta de pasajero común. Acá, si algo falla, se deshace.
//
// El que llama y su empresa salen SIEMPRE de la sesión verificada, nunca del
// body: get_my_role() y get_my_empresa_id() devuelven null si el perfil está
// suspendido o la empresa inactiva.

import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
const error = (mensaje: string, status: number) => json({ error: mensaje }, status);

const ROLES = ["chofer", "admin_empresa"];
const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// La misma regla que core/utils/clave.ts. bcrypt corta en 72.
const CLAVE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,72}$/;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return error("método no permitido", 405);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return error("Falta la sesión", 401);

  let body: { email?: unknown; password?: unknown; nombre?: unknown; rol?: unknown };
  try { body = await req.json(); } catch { return error("Pedido inválido", 400); }
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const nombre = typeof body?.nombre === "string" ? body.nombre.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const rol = typeof body?.rol === "string" ? body.rol : "";

  if (!ROLES.includes(rol)) return error("Rol no permitido", 400);
  if (nombre.length < 2 || nombre.length > 100) return error("Escribí el nombre completo", 400);
  if (email.length > 254 || !CORREO.test(email)) return error("El correo no es válido", 400);
  if (!CLAVE.test(password)) {
    return error("La contraseña necesita al menos 8 caracteres, con mayúscula, minúscula y número", 400);
  }

  const url = Deno.env.get("SUPABASE_URL")!;
  const userClient = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: userError } = await userClient.auth.getUser();
  if (userError || !user) return error("Sesión inválida", 401);

  const [{ data: miRol }, { data: empresaId }] = await Promise.all([
    userClient.rpc("get_my_role"),
    userClient.rpc("get_my_empresa_id"),
  ]);
  if (miRol !== "admin_empresa" || !empresaId) return error("No autorizado", 403);

  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  const { data: creado, error: eUser } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { nombre_completo: nombre },
  });
  if (eUser || !creado?.user) {
    const msg = eUser?.message || "";
    return /already|registered|exists/i.test(msg)
      ? error("Ya existe una cuenta con ese correo", 409)
      : error(msg || "No se pudo crear la cuenta", 400);
  }

  // El perfil nace como pasajero (trigger handle_new_user); acá se lo pasa a
  // la empresa. Si no se pudo, se borra la cuenta recién creada.
  const { data: perfil, error: ePerfil } = await admin.from("profiles")
    .update({ rol, empresa_id: empresaId, created_by_empresa_id: empresaId, nombre_completo: nombre })
    .eq("id", creado.user.id)
    .select("id");
  if (ePerfil || !perfil?.length) {
    await admin.auth.admin.deleteUser(creado.user.id).catch(() => {});
    return error(ePerfil?.message || "No se pudo asignar la cuenta a la empresa", 500);
  }

  return json({ ok: true, id: creado.user.id });
});
