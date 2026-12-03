import { Injectable } from '@angular/core';
import { supabaseClient } from '../supabase-client';
import { SupabaseClient, RealtimeChannel } from '@supabase/supabase-js';
import { environment } from '../../../environments/environment';
import { Favorito, FavoritoEmpresa, NotificacionEmpresa, Horario, Calificacion, UserPreferences, Anuncio, Boleto, ReporteBug, TipoMensajePasajero, TITULO_MENSAJE_PASAJERO, ViajePasajero } from '../models/features.model';
import { Parada, Ruta } from '../models/transport.model';
import { caminataEstimada } from '../utils/viaje';
import { normalizarBusqueda } from '../utils/buscar';

export interface PuntoGeo { lat: number; lng: number; }

// `coords` va en [lng, lat], como lo quiere MapLibre.
export interface RutaAPie {
  coords: [number, number][];
  metros: number;
  minutos: number;
  // false = no se pudo calcular por calles: es la línea recta y un tiempo estimado.
  exacta: boolean;
}

@Injectable({ providedIn: 'root' })
export class FeaturesService {
  private supabase: SupabaseClient;

  constructor() {
    this.supabase = supabaseClient();
  }

  // ---- PUBLICIDAD ----
  // Un solo anuncio por espacio (el de mayor prioridad/`orden` vigente): sin
  // rotación por ahora, JIRB controla cuál se ve cambiando `orden` o
  // desactivando los demás.
  async getAnuncio(tipoEspacio: 'apertura' | 'lista'): Promise<Anuncio | null> {
    const { data, error } = await this.supabase
      .from('anuncios')
      .select('*')
      .eq('tipo_espacio', tipoEspacio)
      .order('orden', { ascending: true })
      .limit(1);
    if (error) throw error;
    return (data && data[0]) || null;
  }

  // ---- FAVORITOS ----
  async getFavoritos(userId: string): Promise<Favorito[]> {
    const { data, error } = await this.supabase
      .from('favoritos')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data as Favorito[];
  }

  async addFavorito(userId: string, rutaId: string): Promise<void> {
    const { error } = await this.supabase
      .from('favoritos')
      .insert({ user_id: userId, ruta_id: rutaId });
    if (error) throw error;
  }

  async removeFavorito(userId: string, rutaId: string): Promise<void> {
    const { error } = await this.supabase
      .from('favoritos')
      .delete()
      .eq('user_id', userId)
      .eq('ruta_id', rutaId);
    if (error) throw error;
  }

  async isFavorito(userId: string, rutaId: string): Promise<boolean> {
    const { data } = await this.supabase
      .from('favoritos')
      .select('id')
      .eq('user_id', userId)
      .eq('ruta_id', rutaId)
      .maybeSingle();
    return !!data;
  }

  // ---- FAVORITOS DE EMPRESA ----
  // Seguir una empresa no es un marcador más: es lo que da acceso a sus buses
  // en vivo y a sus avisos. Lo deciden las policies "Pasajero lee
  // notificaciones de sus empresas favoritas" (20260830000000) y "Ve la posición
  // de los buses de sus empresas" (20260930000000) a partir de esta tabla, así
  // que dar de alta acá es dar de alta en los dos canales.
  async getFavoritosEmpresa(userId: string): Promise<FavoritoEmpresa[]> {
    const { data, error } = await this.supabase
      .from('favoritos_empresa')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data as FavoritoEmpresa[];
  }

  async addFavoritoEmpresa(userId: string, empresaId: string): Promise<void> {
    const { error } = await this.supabase
      .from('favoritos_empresa')
      .insert({ user_id: userId, empresa_id: empresaId });
    if (error) throw error;
  }

  async removeFavoritoEmpresa(userId: string, empresaId: string): Promise<void> {
    const { error } = await this.supabase
      .from('favoritos_empresa')
      .delete()
      .eq('user_id', userId)
      .eq('empresa_id', empresaId);
    if (error) throw error;
  }

  // ---- NOTIFICACIONES DE LAS EMPRESAS QUE SIGO ----
  // Un aviso de atraso de hace cinco días no es información, es ruido. La
  // ventana acota el panel a lo que todavía le sirve al pasajero y de paso le
  // pone un techo a la consulta.
  private readonly NOTIF_VENTANA_DIAS = 7;

  // Sin filtro por usuario ni por empresa a propósito: la policy ya acota a
  // las empresas que el pasajero sigue. Filtrar también acá obligaría a traer
  // primero la lista de favoritos y a mantener dos versiones de la misma regla
  // en sincronía — y la del cliente es la que no se puede hacer cumplir.
  async getNotificaciones(): Promise<NotificacionEmpresa[]> {
    const desde = new Date(Date.now() - this.NOTIF_VENTANA_DIAS * 86400000).toISOString();
    const { data, error } = await this.supabase
      .from('notificaciones_empresa')
      .select('*, empresa:empresas(nombre, logo_url), ruta:rutas(nombre, color), bus:buses(placa, numero_unidad)')
      .gte('created_at', desde)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) throw error;
    return (data || []) as NotificacionEmpresa[];
  }

  async marcarNotificacionesVistas(userId: string): Promise<void> {
    await this.savePreferences(userId, { notificaciones_vistas_at: new Date().toISOString() });
  }

  // El payload de un INSERT de realtime trae la fila cruda, sin los joins de
  // empresa/ruta/bus que el panel necesita para pintarse. En vez de armar a
  // mano una fila a medias, se avisa y el que llama vuelve a pedir la lista:
  // son pocas filas y así lo que se muestra sale siempre de la misma consulta.
  subscribeNotificaciones(onNueva: () => void): RealtimeChannel {
    return this.supabase
      .channel('notificaciones-empresa')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notificaciones_empresa' },
        () => onNueva(),
      )
      .subscribe();
  }

  unsubscribeNotificaciones(channel: RealtimeChannel | null): void {
    if (channel) this.supabase.removeChannel(channel);
  }

  // ---- HORARIOS ----
  async getHorarios(rutaId: string): Promise<Horario[]> {
    const { data, error } = await this.supabase
      .from('horarios')
      .select('*')
      .eq('ruta_id', rutaId);
    if (error) throw error;
    return data as Horario[];
  }

  // ---- CALIFICACIONES ----
  async getCalificaciones(rutaId: string): Promise<Calificacion[]> {
    const { data, error } = await this.supabase
      .from('calificaciones')
      .select('*')
      .eq('ruta_id', rutaId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) throw error;
    return data as Calificacion[];
  }

  async getPromedioCalificacion(rutaId: string): Promise<{ promedio: number; total: number }> {
    const { data, error } = await this.supabase
      .from('calificaciones')
      .select('estrellas')
      .eq('ruta_id', rutaId);
    if (error) throw error;
    const ratings = data as { estrellas: number }[];
    if (ratings.length === 0) return { promedio: 0, total: 0 };
    const sum = ratings.reduce((acc, r) => acc + r.estrellas, 0);
    return { promedio: sum / ratings.length, total: ratings.length };
  }

  async addCalificacion(userId: string, rutaId: string, estrellas: number, comentario?: string, busId?: string): Promise<void> {
    const { error } = await this.supabase
      .from('calificaciones')
      .insert({ user_id: userId, ruta_id: rutaId, estrellas, comentario: comentario || null, bus_id: busId || null });
    if (error) throw error;
  }

  // ---- MENSAJES DEL PASAJERO (Ayuda y contacto) ----
  // Van a reportes_bugs (20261109120200): sin empresa los lee JIRB; las quejas
  // y felicitaciones van con la empresa y las lee también ella.
  async enviarMensajePasajero(autorId: string, tipo: TipoMensajePasajero, descripcion: string, empresaId: string | null): Promise<void> {
    const { error } = await this.supabase.from('reportes_bugs').insert({
      autor_id: autorId,
      titulo: TITULO_MENSAJE_PASAJERO[tipo],
      descripcion,
      empresa_id: empresaId,
      origen: 'pasajero',
    });
    if (error) throw error;
  }

  async getMisMensajes(autorId: string): Promise<ReporteBug[]> {
    const { data, error } = await this.supabase
      .from('reportes_bugs')
      .select('*, empresa:empresas(nombre)')
      .eq('autor_id', autorId)
      .eq('origen', 'pasajero')
      .order('created_at', { ascending: false })
      .limit(20);
    if (error) throw error;
    return data as ReporteBug[];
  }

  // ---- HISTORIAL DE VIAJES DEL PASAJERO (20261109120400) ----
  async anotarViaje(viaje: Omit<ViajePasajero, 'id' | 'completado' | 'created_at' | 'ruta' | 'ruta2' | 'subir' | 'bajar'>): Promise<string> {
    const { data, error } = await this.supabase.from('viajes_pasajero').insert(viaje).select('id').single();
    if (error) throw error;
    return (data as { id: string }).id;
  }

  async completarViaje(id: string): Promise<void> {
    const { error } = await this.supabase.from('viajes_pasajero').update({ completado: true }).eq('id', id);
    if (error) throw error;
  }

  async getMisViajes(): Promise<ViajePasajero[]> {
    // Dos FK a rutas y dos a paradas: hay que nombrar cuál es cuál (PGRST201).
    const { data, error } = await this.supabase
      .from('viajes_pasajero')
      .select(`*,
        ruta:rutas!viajes_pasajero_ruta_id_fkey(nombre, color),
        ruta2:rutas!viajes_pasajero_ruta2_id_fkey(nombre, color),
        subir:paradas!viajes_pasajero_subir_parada_id_fkey(nombre),
        bajar:paradas!viajes_pasajero_bajar_parada_id_fkey(nombre)`)
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) throw error;
    return data as ViajePasajero[];
  }

  async borrarViaje(id: string): Promise<void> {
    const { error } = await this.supabase.from('viajes_pasajero').delete().eq('id', id);
    if (error) throw error;
  }

  // ---- PREFERENCES ----
  async getPreferences(userId: string): Promise<UserPreferences | null> {
    const { data } = await this.supabase
      .from('user_preferences')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();
    return data as UserPreferences | null;
  }

  async savePreferences(userId: string, prefs: Partial<UserPreferences>): Promise<void> {
    const { error } = await this.supabase
      .from('user_preferences')
      .upsert({ user_id: userId, ...prefs, updated_at: new Date().toISOString() });
    if (error) throw error;
  }

  // Nombres de terminales/estaciones municipales suelen no existir tal cual en el
  // mapa; esto deja solo el nombre del pueblo/ciudad real para reintentar la búsqueda.
  private cleanPlaceQuery(query: string): string {
    return query
      .replace(/\b(terminal|municipal|estaci[oó]n|autobuses|buses|de)\b/gi, ' ')
      .replace(/\s*,\s*/g, ', ')
      .replace(/\s+/g, ' ')
      .replace(/^[,\s]+/, '')
      .trim();
  }

  // ---- BÚSQUEDA DE LUGARES (autocompletado) ----
  async searchPlaces(query: string): Promise<{ label: string; lat: number; lng: number }[]> {
    const q = query.trim();
    if (q.length < 2) return [];

    // El sesgo hacia terminales siempre se arma sobre el nombre YA limpiado de
    // palabras genéricas, nunca sobre el texto crudo — si no, escribir el nombre
    // completo de una terminal ("Terminal de Buses Municipal de X") termina
    // buscando "terminal de buses Terminal de Buses Municipal de X", que no
    // encuentra nada. Nominatim tampoco prioriza la terminal si buscás solo
    // el nombre del pueblo o el de una empresa (ej. "Pulmitan"), así que se
    // consultan varias variantes en paralelo: "terminal de buses X" cubre
    // terminales municipales, "terminal X" cubre terminales con nombre de
    // empresa (ej. "Terminal Pulmitan").
    //
    // Dos buscadores, porque cada uno falla donde el otro acierta: OpenStreetMap
    // (Nominatim) encuentra hospitales, terminales y comercios; MapTiler, el
    // mismo que dibuja el mapa, encuentra bien ciudades y barrios y aguanta más
    // uso. Si uno no responde, queda el otro.
    const cleaned = this.cleanPlaceQuery(q) || q;
    const [custom, osm, maptiler, terminales] = await Promise.all([
      this.searchCustomPlaces(q),
      this.searchNominatim(q, 5),
      this.searchMaptiler(q, 5),
      this.searchNominatim(`terminal ${cleaned}`, 3),
    ]);

    const merged: { label: string; lat: number; lng: number }[] = [];
    const seen = new Set<string>();
    for (const list of [custom, osm, maptiler, terminales]) {
      for (const item of list) {
        // El mismo lugar llega de los dos buscadores con el centro corrido
        // unos metros: se compara por nombre y zona además de por punto.
        const punto = `${item.lat.toFixed(4)},${item.lng.toFixed(4)}`;
        const zona = `${normalizarBusqueda(item.label.split(',')[0])}@${item.lat.toFixed(2)},${item.lng.toFixed(2)}`;
        if (seen.has(punto) || seen.has(zona)) continue;
        seen.add(punto);
        seen.add(zona);
        merged.push(item);
      }
    }
    return merged.slice(0, 8);
  }

  // ---- LUGARES PERSONALIZADOS (lo que el mapa público no tiene mapeado) ----
  async searchCustomPlaces(query: string): Promise<{ label: string; lat: number; lng: number }[]> {
    const { data, error } = await this.supabase
      .from('lugares_personalizados')
      .select('nombre, latitud, longitud')
      .ilike('nombre', `%${query}%`)
      .limit(5);
    if (error || !data) return [];
    return data.map(d => ({ label: d.nombre, lat: d.latitud, lng: d.longitud }));
  }

  async addCustomPlace(nombre: string, lat: number, lng: number): Promise<void> {
    const { error } = await this.supabase.from('lugares_personalizados').insert({ nombre, latitud: lat, longitud: lng });
    if (error) throw error;
  }

  // Se llama directo desde el navegador (los dos permiten CORS). Antes pasaba
  // por la función `geocode` de Supabase, pero Nominatim dejó de contestarle
  // al servidor (devolvía la lista vacía para todo, hasta "Liberia") y además
  // su límite de 20 consultas por minuto se gastaba en cinco búsquedas. Desde
  // el navegador cada pasajero consulta con su propia conexión.
  private async searchNominatim(query: string, limit: number): Promise<{ label: string; lat: number; lng: number }[]> {
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}`
      + `&format=json&limit=${limit}&countrycodes=cr&accept-language=es`;
    const data = await this.getJson(url);
    if (!Array.isArray(data)) return [];
    return data
      .map((d: any) => ({ label: String(d.display_name ?? ''), lat: parseFloat(d.lat), lng: parseFloat(d.lon) }))
      .filter(p => p.label && Number.isFinite(p.lat) && Number.isFinite(p.lng));
  }

  // La clave de MapTiler es la pública del mapa, limitada a los dominios de
  // la app desde el panel de MapTiler.
  private async searchMaptiler(query: string, limit: number): Promise<{ label: string; lat: number; lng: number }[]> {
    if (!environment.maptilerKey) return [];
    const url = `https://api.maptiler.com/geocoding/${encodeURIComponent(query)}.json`
      + `?key=${environment.maptilerKey}&country=cr&language=es&limit=${limit}`;
    const data = await this.getJson(url);
    const features = Array.isArray(data?.features) ? data.features : [];
    return features
      .map((f: any) => ({ label: String(f.place_name ?? f.text ?? ''), lat: Number(f.center?.[1]), lng: Number(f.center?.[0]) }))
      .filter((p: { label: string; lat: number; lng: number }) => p.label && Number.isFinite(p.lat) && Number.isFinite(p.lng));
  }

  // Un buscador colgado no puede dejar el panel girando para siempre.
  private async getJson(url: string): Promise<any> {
    try {
      // AbortSignal.timeout no existe en WebViews de Android viejos.
      const signal = typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function'
        ? (AbortSignal as any).timeout(6000) as AbortSignal
        : undefined;
      const res = await fetch(url, { signal });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  // ---- GEOCODIFICACIÓN (nombre de lugar -> coordenadas) ----
  async geocode(query: string): Promise<{ lat: number; lng: number } | null> {
    const direct = await this.geocodeRaw(query);
    if (direct) return direct;

    const cleaned = this.cleanPlaceQuery(query);
    if (cleaned && cleaned.toLowerCase() !== query.toLowerCase()) {
      return this.geocodeRaw(cleaned);
    }
    return null;
  }

  private async geocodeRaw(query: string): Promise<{ lat: number; lng: number } | null> {
    const [osm] = await this.searchNominatim(query, 1);
    if (osm) return { lat: osm.lat, lng: osm.lng };
    const [mt] = await this.searchMaptiler(query, 1);
    return mt ? { lat: mt.lat, lng: mt.lng } : null;
  }

  // ---- ETA & PARADA CERCANA ----
  findNearestStop(userLat: number, userLng: number, paradas: Parada[]): { parada: Parada; distanceKm: number } | null {
    if (paradas.length === 0) return null;
    let nearest: Parada = paradas[0];
    let minDist = Infinity;

    for (const p of paradas) {
      const d = this.haversine(userLat, userLng, p.latitud, p.longitud);
      if (d < minDist) {
        minDist = d;
        nearest = p;
      }
    }
    return { parada: nearest, distanceKm: minDist };
  }

  // ---- TRAZADO DE RUTA (siguiendo calles) ----
  async fetchRoadRouteCoords(paradas: Parada[]): Promise<[number, number][]> {
    const fallback: [number, number][] = paradas.map(p => [p.latitud, p.longitud]);
    if (paradas.length < 2) return fallback;

    const waypoints = paradas.map(p => `${p.longitud},${p.latitud}`).join(';');
    const url = `https://router.project-osrm.org/route/v1/driving/${waypoints}?overview=full&geometries=geojson`;

    try {
      const res = await fetch(url);
      const data = await res.json();
      const geoCoords = data?.routes?.[0]?.geometry?.coordinates;
      if (data.code === 'Ok' && Array.isArray(geoCoords) && geoCoords.length > 1) {
        return geoCoords.map((c: number[]) => [c[1], c[0]] as [number, number]);
      }
    } catch {}

    return fallback;
  }

  // ---- CÓMO LLEGAR A PIE ----
  // Camino por calles hasta una parada, vía la función `ruta-a-pie` (ver su
  // cabecera: pasa por nuestro servidor para no mandar la ubicación del
  // pasajero, con su IP, directo a un tercero).
  //
  // Nunca falla hacia afuera: si el enrutador no responde, devuelve la línea
  // recta con un tiempo estimado y `exacta: false`, para que la pantalla
  // pueda decir "aprox." en vez de quedarse sin nada.
  async rutaAPie(desde: PuntoGeo, hasta: PuntoGeo): Promise<RutaAPie> {
    try {
      const { data, error } = await this.supabase.functions.invoke('ruta-a-pie', { body: { desde, hasta } });
      const coords = (data as any)?.coords;
      if (!error && Array.isArray(coords) && coords.length > 1) {
        const metros = Number((data as any).metros) || 0;
        const segundos = Number((data as any).segundos) || 0;
        return {
          coords: coords as [number, number][],
          metros,
          minutos: Math.max(1, Math.round(segundos / 60)),
          exacta: true,
        };
      }
    } catch {}

    const estimado = this.estimarCaminata(this.haversine(desde.lat, desde.lng, hasta.lat, hasta.lng));
    return {
      coords: [[desde.lng, desde.lat], [hasta.lng, hasta.lat]],
      metros: estimado.metros,
      minutos: estimado.minutos,
      exacta: false,
    };
  }

  // Estimación sin enrutador, a partir de la distancia en línea recta. Las
  // calles alargan el camino cerca de un 30 %, y se camina a unos 4,5 km/h
  // (75 m por minuto), que es también lo que asume el enrutador.
  estimarCaminata(lineaRectaKm: number): { metros: number; minutos: number } {
    return caminataEstimada(lineaRectaKm);
  }

  distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
    return this.haversine(lat1, lon1, lat2, lon2);
  }

  // ---- BOLETOS (QR) ----
  // Todavía no hay pasarela de pago real: el boleto se crea directo en
  // estado 'pagado'. El día que se conecte un método de pago, este método
  // es el único lugar que cambia — insertar en 'pendiente_pago' primero y
  // recién pasar a 'pagado' cuando el proveedor confirme el cobro.
  async comprarBoleto(pasajeroId: string, ruta: Ruta): Promise<Boleto> {
    const { data, error } = await this.supabase
      .from('boletos')
      .insert({
        pasajero_id: pasajeroId,
        ruta_id: ruta.id,
        empresa_id: ruta.empresa_id,
        precio: ruta.precio || 0,
      })
      .select('*, ruta:rutas(nombre,origen,destino,color)')
      .single();
    if (error) throw error;
    return data as Boleto;
  }

  async getMisBoletos(pasajeroId: string): Promise<Boleto[]> {
    const { data, error } = await this.supabase
      .from('boletos')
      .select('*, ruta:rutas(nombre,origen,destino,color), empresa:empresas(nombre)')
      .eq('pasajero_id', pasajeroId)
      .order('creado_at', { ascending: false });
    if (error) throw error;
    return data as Boleto[];
  }

  async generarQR(texto: string): Promise<string> {
    const QRCode = await import('qrcode');
    return QRCode.toDataURL(texto, { margin: 1, width: 260, color: { dark: '#0c1a2b', light: '#ffffff' } });
  }

  // Rumbo en grados (0 = norte, 90 = este) del punto 1 al 2. Se usa para
  // orientar el ícono del bus cuando el dispositivo no reporta `heading`
  // propio, que es lo habitual en teléfonos sin brújula o detenidos.
  bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const toRad = (d: number) => d * Math.PI / 180;
    const dLon = toRad(lon2 - lon1);
    const y = Math.sin(dLon) * Math.cos(toRad(lat2));
    const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
      Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }

  private haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
}
