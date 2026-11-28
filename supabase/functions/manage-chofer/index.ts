// Elimina o resetea la contraseña de un chofer, o de otra cuenta
// admin_empresa de la misma empresa ("mi equipo"), EN NOMBRE del admin de
// su empresa (o de un admin JIRB). El nombre del archivo quedó de cuando
// solo manejaba choferes; ahora cubre ambos. Igual que delete-account, el
// borrado real de auth.users necesita la service_role key, que nunca puede
// vivir en el navegador — por eso corre server-to-server acá.
//
// El id del que llama SIEMPRE se deriva del JWT verificado, nunca del body, y
// su rol y empresa salen de get_my_role()/get_my_empresa_id(): dan null si el
// perfil está suspendido o la empresa inactiva, así que esas cuentas no pueden
// borrar ni restablecer nada aunque su sesión siga viva.
// El objetivo sí viene en el body, pero se valida contra su propia fila en
// `profiles` (rol='chofer' o 'admin_empresa', y misma empresa que el que
// llama, salvo que el que llama sea admin_jirb) antes de tocar nada. Un
// admin_empresa tampoco puede borrarse ni resetearse su propia contraseña
// a sí mismo por acá.

import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonError(message: string, status: number) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// La misma regla que core/utils/clave.ts. bcrypt corta en 72.
const CLAVE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,72}$/;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return jsonError("Falta la sesión", 401);

  let body: { choferId?: string; action?: string; newPassword?: string };
  try {
    body = await req.json();
  } catch {
    return jsonError("Pedido inválido", 400);
  }
  const { choferId, action, newPassword } = body;
  if (!choferId || (action !== "delete" && action !== "reset_password")) {
    return jsonError("Falta la cuenta o la acción", 400);
  }
  if (action === "reset_password" && (typeof newPassword !== "string" || !CLAVE.test(newPassword))) {
    return jsonError("La contraseña necesita al menos 8 caracteres, con mayúscula, minúscula y número", 400);
  }

  const userClient = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } } },
  );
  const { data: { user }, error: userError } = await userClient.auth.getUser();
  if (userError || !user) return jsonError("Sesión inválida", 401);

  const [{ data: miRol }, { data: miEmpresaId }] = await Promise.all([
    userClient.rpc("get_my_role"),
    userClient.rpc("get_my_empresa_id"),
  ]);
  if (miRol !== "admin_jirb" && !(miRol === "admin_empresa" && miEmpresaId)) {
    return jsonError("No autorizado", 403);
  }

  const adminClient = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const { data: target, error: targetError } = await adminClient
    .from("profiles")
    .select("rol, empresa_id")
    .eq("id", choferId)
    .single();
  if (targetError || !target) return jsonError("Esa cuenta ya no existe", 404);
  if (target.rol !== "chofer" && target.rol !== "admin_empresa") {
    return jsonError("Esa cuenta no es de un chofer ni de un administrador", 403);
  }
  if (miRol === "admin_empresa" && target.empresa_id !== miEmpresaId) {
    return jsonError("Esa cuenta no es de tu empresa", 403);
  }
  // Un admin_empresa gestionando "mi equipo" no puede usarse esto para
  // borrarse o resetearse su propia contraseña -- ese flujo (si hace falta)
  // es otro, con otras confirmaciones.
  if (target.rol === "admin_empresa" && choferId === user.id) {
    return jsonError("no podés gestionar tu propia cuenta desde acá", 400);
  }

  if (action === "delete") {
    // buses.chofer_id no tiene FK a profiles/auth.users: si no se limpia acá
    // queda apuntando a un chofer que ya no existe.
    await adminClient.from("buses").update({ chofer_id: null }).eq("chofer_id", choferId);
    const { error } = await adminClient.auth.admin.deleteUser(choferId);
    if (error) return jsonError(error.message, 500);
  } else {
    const { error } = await adminClient.auth.admin.updateUserById(choferId, { password: newPassword });
    if (error) return jsonError(error.message, 500);
  }

  return new Response(JSON.stringify({ success: true }), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
