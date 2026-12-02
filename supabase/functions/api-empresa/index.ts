// API privada de una empresa (plan Enterprise), para que otro sistema suyo
// lea sus datos sin entrar al panel.
//
//   GET /functions/v1/api-empresa/buses
//       Sus buses con estado, ruta, chofer y la última posición del día.
//   GET /functions/v1/api-empresa/viajes?desde=AAAA-MM-DD&hasta=AAAA-MM-DD
//       Viajes del período (días en hora de Costa Rica, 92 días como máximo).
//   GET /functions/v1/api-empresa/rutas
//       Rutas con sus paradas y horarios.
//
// Autenticación: cabecera "Authorization: Bearer bxk_..." (o "x-api-key"),
// con una clave creada en el panel (ver api_claves). verify_jwt = false porque
// la clave no es un JWT. La empresa sale SIEMPRE de la clave, nunca de la
// petición, y en cada llamada se revisa que la clave siga viva, que la
// empresa esté activa y que su plan siga siendo Enterprise.
//
// Lo público (rutas, horarios y buses en vivo sin chofer) ya sale sin clave
// por la función gtfs.

import { createClient } from "jsr:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-api-key, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
const error = (status: number, mensaje: string) => json({ error: mensaje }, status);

async function sha256(texto: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const DIA_MS = 86_400_000;

// Medianoche de Costa Rica (UTC-6 todo el año, sin horario de verano).
function inicioDiaCR(fecha: string): string {
  return new Date(Date.parse(`${fecha}T00:00:00-06:00`)).toISOString();
}

async function empresaDeLaClave(req: Request): Promise<{ empresaId: string; claveId: string } | Response> {
  const auth = req.headers.get("authorization") || "";
  const clave = (auth.toLowerCase().startsWith("bearer ") ? auth.slice(7) : req.headers.get("x-api-key") || "").trim();
  if (!/^bxk_[0-9a-f]{40}$/.test(clave)) return error(401, "Falta la clave de la API o no tiene el formato bxk_…");

  const { data: fila, error: e } = await admin
    .from("api_claves")
    .select("id, empresa_id, revocada_at, ultimo_uso, empresas!inner(estado)")
    .eq("hash", await sha256(clave))
    .maybeSingle();
  if (e) return error(500, "No se pudo verificar la clave");
  if (!fila || fila.revocada_at) return error(401, "La clave no existe o fue revocada");
  if ((fila as any).empresas?.estado !== "activo") return error(403, "La empresa no está activa");

  const { data: tiene, error: ePlan } = await admin.rpc("empresa_tiene_api", { p_empresa: fila.empresa_id });
  if (ePlan) return error(500, "No se pudo verificar el plan");
  if (!tiene) return error(403, "La API está incluida en el plan Enterprise");

  // Último uso, a lo sumo una vez por minuto: es para que la empresa vea en
  // el panel si una clave se sigue usando antes de revocarla.
  if (!fila.ultimo_uso || Date.now() - Date.parse(fila.ultimo_uso) > 60_000) {
    admin.from("api_claves").update({ ultimo_uso: new Date().toISOString() }).eq("id", fila.id).then(() => {});
  }
  return { empresaId: fila.empresa_id, claveId: fila.id };
}

async function buses(empresaId: string): Promise<Response> {
  const { data: lista, error: e } = await admin
    .from("buses")
    .select("id, placa, numero_unidad, estado, capacidad, ocupacion, ruta:rutas(id, nombre, codigo_ruta), chofer:profiles!buses_chofer_id_fkey(id, nombre_completo)")
    .eq("empresa_id", empresaId)
    .order("placa");
  if (e) return error(500, "No se pudieron leer los buses");

  const ids = new Set((lista || []).map((b) => b.id));
  const { data: locs, error: eLoc } = await admin.rpc("latest_bus_locations", { p_max_age_minutes: 1440 });
  if (eLoc) return error(500, "No se pudieron leer las posiciones");
  const ultima = new Map<string, any>();
  for (const l of locs || []) if (ids.has(l.bus_id)) ultima.set(l.bus_id, l);

  return json({
    buses: (lista || []).map((b: any) => {
      const l = ultima.get(b.id);
      return {
        id: b.id,
        placa: b.placa,
        unidad: b.numero_unidad,
        estado: b.estado,
        capacidad: b.capacidad,
        ocupacion: b.ocupacion,
        ruta: b.ruta ? { id: b.ruta.id, nombre: b.ruta.nombre, codigo: b.ruta.codigo_ruta } : null,
        chofer: b.chofer ? { id: b.chofer.id, nombre: b.chofer.nombre_completo } : null,
        ultima_posicion: l
          ? { latitud: l.latitud, longitud: l.longitud, velocidad_kmh: l.velocidad, rumbo: l.heading, hora: l.timestamp }
          : null,
      };
    }),
  });
}

async function viajes(empresaId: string, url: URL): Promise<Response> {
  const desde = url.searchParams.get("desde") || "";
  const hasta = url.searchParams.get("hasta") || "";
  if (!FECHA.test(desde) || !FECHA.test(hasta)) return error(400, "Pasá desde y hasta como AAAA-MM-DD");
  const ini = inicioDiaCR(desde);
  const fin = new Date(Date.parse(inicioDiaCR(hasta)) + DIA_MS).toISOString();
  const dias = (Date.parse(fin) - Date.parse(ini)) / DIA_MS;
  if (!(dias >= 1) || dias > 92) return error(400, "El período va de 1 a 92 días y desde no puede ser después de hasta");

  const { data, error: e } = await admin
    .from("viajes")
    .select("id, inicio, fin, estado, distancia_km, bus:buses!inner(id, placa, empresa_id), ruta:rutas(id, nombre), chofer:profiles(id, nombre_completo)")
    .eq("bus.empresa_id", empresaId)
    .gte("inicio", ini)
    .lt("inicio", fin)
    .order("inicio")
    .limit(5000);
  if (e) return error(500, "No se pudieron leer los viajes");

  return json({
    desde, hasta,
    viajes: (data || []).map((v: any) => ({
      id: v.id,
      inicio: v.inicio,
      fin: v.fin,
      estado: v.estado,
      distancia_km: v.distancia_km,
      bus: { id: v.bus.id, placa: v.bus.placa },
      ruta: v.ruta ? { id: v.ruta.id, nombre: v.ruta.nombre } : null,
      chofer: v.chofer ? { id: v.chofer.id, nombre: v.chofer.nombre_completo } : null,
    })),
    // Si llega a 5000, que lo pidan en períodos más cortos.
    truncado: (data || []).length === 5000,
  });
}

async function rutas(empresaId: string): Promise<Response> {
  const { data, error: e } = await admin
    .from("rutas")
    .select("id, nombre, codigo_ruta, origen, destino, estado, precio, color, paradas(id, nombre, latitud, longitud, orden), horarios(dia, primera_salida, ultima_salida, frecuencia_minutos), horario_salidas(dia, hora)")
    .eq("empresa_id", empresaId)
    .order("nombre");
  if (e) return error(500, "No se pudieron leer las rutas");
  return json({
    rutas: (data || []).map((r: any) => ({
      ...r,
      paradas: [...(r.paradas || [])].sort((a: any, b: any) => (a.orden ?? 0) - (b.orden ?? 0)),
    })),
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "GET") return error(405, "Solo GET");

  const quien = await empresaDeLaClave(req);
  if (quien instanceof Response) return quien;

  const url = new URL(req.url);
  const recurso = url.pathname.split("/").filter(Boolean).pop();
  try {
    switch (recurso) {
      case "buses": return await buses(quien.empresaId);
      case "viajes": return await viajes(quien.empresaId, url);
      case "rutas": return await rutas(quien.empresaId);
      default: return error(404, "Recursos: /buses, /viajes?desde=AAAA-MM-DD&hasta=AAAA-MM-DD, /rutas");
    }
  } catch (e) {
    console.error("api-empresa", e);
    return error(500, "Error inesperado");
  }
});
