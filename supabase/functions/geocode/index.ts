// Proxy hacia Nominatim (OpenStreetMap) para geocodificación de lugares.
// Llamado server-to-server: evita el bloqueo de CORS que sufre el navegador
// al llamar directo a Nominatim, y permite mandar un User-Agent identificable
// como pide su política de uso.
//
// Incluye rate-limit por IP (respaldado en Postgres, no en memoria) porque
// esta función es pública sin autenticación: sin límite, un abuso masivo
// podría agotar la cuota de invocaciones de Supabase o hacer que Nominatim
// bloquee nuestro User-Agent para siempre.

import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 20;

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

async function isRateLimited(ip: string): Promise<boolean> {
  const now = new Date();
  const { data: row } = await supabase
    .from("geocode_rate_limit")
    .select("window_start, count")
    .eq("ip", ip)
    .maybeSingle();

  if (!row) {
    await supabase.from("geocode_rate_limit").insert({ ip, window_start: now.toISOString(), count: 1 });
    return false;
  }

  const windowAge = now.getTime() - new Date(row.window_start).getTime();
  if (windowAge > RATE_LIMIT_WINDOW_MS) {
    await supabase.from("geocode_rate_limit").update({ window_start: now.toISOString(), count: 1 }).eq("ip", ip);
    return false;
  }

  if (row.count >= RATE_LIMIT_MAX) return true;

  await supabase.from("geocode_rate_limit").update({ count: row.count + 1 }).eq("ip", ip);
  return false;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";

  if (await isRateLimited(ip)) {
    return new Response(JSON.stringify({ error: "too many requests" }), {
      status: 429,
      headers: { ...corsHeaders, "Content-Type": "application/json", "Retry-After": "60" },
    });
  }

  const url = new URL(req.url);
  const q = url.searchParams.get("q");
  const limit = url.searchParams.get("limit") || "5";

  if (!q) {
    return new Response(JSON.stringify({ error: "missing q param" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // Primero Nominatim. Si no contesta bien (bloqueo, caída, HTML en vez de
  // JSON), se pregunta a Photon, que usa los mismos datos de OpenStreetMap.
  // Antes, cualquier falla de Nominatim terminaba en una lista vacía y el
  // buscador decía "Sin resultados" hasta para "Nicoya" o "Liberia", sin que
  // quedara rastro de por qué.
  let lugares = await buscarEnNominatim(q, limit);
  if (lugares === null) lugares = await buscarEnPhoton(q, limit);

  return new Response(JSON.stringify(lugares ?? []), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});

type Lugar = { display_name: string; lat: string; lon: string };

// `null` = Nominatim no respondió como corresponde; `[]` = respondió que no
// hay nada (y entonces no vale la pena preguntarle a nadie más).
async function buscarEnNominatim(q: string, limit: string): Promise<Lugar[] | null> {
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=${limit}&countrycodes=cr`;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Buxci/1.0 (hola@buxci.com)" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      console.error(`geocode: Nominatim respondió ${res.status}`);
      return null;
    }
    const data = await res.json();
    return Array.isArray(data) ? data : null;
  } catch (err) {
    console.error("geocode: Nominatim falló:", err instanceof Error ? err.message : err);
    return null;
  }
}

// Photon (komoot): mismos datos de OpenStreetMap, otro servidor. Se limita a
// Costa Rica con un recuadro y se devuelve con la forma de Nominatim, que es
// la que la app ya sabe leer.
const COSTA_RICA = "-86.0,8.0,-82.5,11.3";
async function buscarEnPhoton(q: string, limit: string): Promise<Lugar[] | null> {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=${limit}&bbox=${COSTA_RICA}`;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Buxci/1.0 (hola@buxci.com)" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      console.error(`geocode: Photon respondió ${res.status}`);
      return null;
    }
    const data = await res.json();
    // deno-lint-ignore no-explicit-any
    return (data?.features ?? []).flatMap((f: any) => {
      const [lon, lat] = f?.geometry?.coordinates ?? [];
      if (typeof lat !== "number" || typeof lon !== "number") return [];
      const p = f.properties ?? {};
      const calle = [p.street, p.housenumber].filter(Boolean).join(" ");
      const partes = [p.name, calle, p.district, p.city, p.county, p.state, p.country ?? "Costa Rica"]
        .filter((x: unknown, i: number, a: unknown[]) => x && a.indexOf(x) === i);
      return [{ display_name: partes.join(", "), lat: String(lat), lon: String(lon) }];
    });
  } catch (err) {
    console.error("geocode: Photon falló:", err instanceof Error ? err.message : err);
    return null;
  }
}
