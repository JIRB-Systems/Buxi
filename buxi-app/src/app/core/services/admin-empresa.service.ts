import { Injectable } from '@angular/core';
import { supabaseClient } from '../supabase-client';
import { SupabaseClient } from '@supabase/supabase-js';
import { Bus, Ruta, Parada, BusLocation, Empresa, TarifaAresep } from '../models/transport.model';
import { Horario, HorarioSalida, ReporteBug, AvisoSistema, Plan, Suscripcion, SolicitudPlan, Factura, Viaje, MensajeChofer, NotificacionEmpresa, TipoNotificacion } from '../models/features.model';
import { UserProfile } from '../models/user-profile.model';

export interface PuntualidadRuta {
  ruta_id: string;
  ruta_nombre: string;
  viajes: number;
  comparables: number;
  a_tiempo: number;
  tarde: number;
  temprano: number;
  desvio_promedio: number | null;
}

@Injectable({ providedIn: 'root' })
export class AdminEmpresaService {
  private supabase: SupabaseClient;

  constructor() {
    this.supabase = supabaseClient();
  }

  // ---- RUTAS ----
  async getRutas(empresaId: string): Promise<Ruta[]> {
    const { data, error } = await this.supabase
      .from('rutas')
      .select('*')
      .eq('empresa_id', empresaId)
      .order('nombre');
    if (error) throw error;
    return data as Ruta[];
  }

  async createRuta(ruta: Partial<Ruta>): Promise<Ruta> {
    const { data, error } = await this.supabase.from('rutas').insert(ruta).select().single();
    if (error) throw error;
    return data as Ruta;
  }

  async updateRuta(id: string, updates: Partial<Ruta>): Promise<Ruta> {
    const { data, error } = await this.supabase.from('rutas').update(updates).eq('id', id).select().single();
    if (error) throw error;
    return data as Ruta;
  }

  // ---- PUNTUALIDAD ----
  // Salidas de los choferes contra el horario cargado (ver la migración
  // puntualidad). RLS hace que cada empresa vea solo lo suyo.
  async getPuntualidad(dias = 30): Promise<PuntualidadRuta[]> {
    const { data, error } = await this.supabase.rpc('puntualidad_empresa', { p_dias: dias });
    if (error) throw error;
    return (data || []) as PuntualidadRuta[];
  }

  // ---- GTFS ----
  // Por ruta: cuántas paradas, salidas exactas y horarios por frecuencia
  // tiene. Google solo publica rutas con paradas y algún horario.
  async getEstadoGtfs(rutaIds: string[]): Promise<Record<string, { paradas: number; horarios: number }>> {
    const estado: Record<string, { paradas: number; horarios: number }> = {};
    for (const id of rutaIds) estado[id] = { paradas: 0, horarios: 0 };
    if (!rutaIds.length) return estado;
    const [p, s, h] = await Promise.all([
      this.supabase.from('paradas').select('ruta_id').in('ruta_id', rutaIds),
      this.supabase.from('horario_salidas').select('ruta_id').in('ruta_id', rutaIds),
      this.supabase.from('horarios').select('ruta_id').in('ruta_id', rutaIds),
    ]);
    for (const r of [p, s, h]) if (r.error) throw r.error;
    for (const f of p.data || []) estado[f.ruta_id].paradas++;
    for (const f of [...(s.data || []), ...(h.data || [])]) estado[f.ruta_id].horarios++;
    return estado;
  }

  // ---- ALERTAS ----
  // Qué avisos ve la empresa y con qué umbral (ver empresa_alertas). Sin fila
  // guardada valen los de siempre. Las emergencias no se configuran: siempre avisan.
  async getConfigAlertas(empresaId: string): Promise<ConfigAlertas> {
    const { data, error } = await this.supabase
      .from('empresa_alertas').select('*').eq('empresa_id', empresaId).maybeSingle();
    if (error) throw error;
    return { ...ALERTAS_DEFECTO, ...(data || {}) };
  }

  async guardarConfigAlertas(empresaId: string, c: ConfigAlertas): Promise<void> {
    const fila = {
      empresa_id: empresaId,
      avisar_sin_senal: c.avisar_sin_senal, sin_senal_seg: c.sin_senal_seg,
      avisar_atraso: c.avisar_atraso, atraso_min: c.atraso_min,
      avisar_ruta_sin_bus: c.avisar_ruta_sin_bus, avisar_bus_sin_chofer: c.avisar_bus_sin_chofer,
      avisar_gps: c.avisar_gps, avisar_sin_precio: c.avisar_sin_precio,
      sonido: c.sonido, updated_at: new Date().toISOString(),
    };
    const { data, error } = await this.supabase.from('empresa_alertas').upsert(fila).select('empresa_id');
    if (error) throw error;
    // RLS no da error cuando no deja escribir: devuelve cero filas.
    if (!data?.length) throw new Error('No tenés permiso para cambiar las alertas de esta empresa');
  }

  // Atraso de salida de cada bus propio con viaje en curso (el mismo cálculo
  // que ve el pasajero, ver buses_en_vivo).
  async getAtrasos(empresaId: string): Promise<{ bus_id: string; placa: string; retraso_min: number }[]> {
    const { data, error } = await this.supabase.rpc('buses_en_vivo', { p_ruta_id: null });
    if (error) throw error;
    return ((data || []) as any[])
      .filter(f => f.empresa_id === empresaId && f.retraso_min != null)
      .map(f => ({ bus_id: f.bus_id, placa: f.placa, retraso_min: f.retraso_min }));
  }

  // La empresa contra el promedio de las demás (ver comparativo_sector).
  async getComparativoSector(desde: string, hasta: string): Promise<ComparativoSector> {
    const { data, error } = await this.supabase.rpc('comparativo_sector', { p_desde: desde, p_hasta: hasta });
    if (error) throw error;
    return data as ComparativoSector;
  }

  // ---- API PRIVADA (plan Enterprise, ver api_claves y la función api-empresa) ----
  async tieneApi(): Promise<boolean> {
    const { data, error } = await this.supabase.rpc('mi_empresa_tiene_api');
    if (error) throw error;
    return !!data;
  }

  async getClavesApi(): Promise<ClaveApi[]> {
    const { data, error } = await this.supabase
      .from('api_claves')
      .select('id, nombre, prefijo, created_at, ultimo_uso, revocada_at')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data || []) as ClaveApi[];
  }

  // Devuelve la clave completa: es la única vez que se puede ver.
  async crearClaveApi(nombre: string): Promise<string> {
    const { data, error } = await this.supabase.rpc('crear_clave_api', { p_nombre: nombre });
    if (error) throw error;
    return (data as { clave: string }).clave;
  }

  async revocarClaveApi(id: string): Promise<void> {
    const { error } = await this.supabase.rpc('revocar_clave_api', { p_id: id });
    if (error) throw error;
  }

  // ---- TARIFAS DE ARESEP ----
  // Busca tramos por código de ruta ("521"), nombre de ruta o nombre de tramo.
  // El texto va dentro de un filtro `or` de PostgREST: se le sacan los
  // caracteres que cambiarían la consulta (coma, paréntesis, comodines).
  async buscarTarifasAresep(texto: string): Promise<TarifaAresep[]> {
    const q = texto.replace(/[,()%*\\]/g, ' ').replace(/\s+/g, ' ').trim();
    if (q.length < 2) return [];
    const { data, error } = await this.supabase
      .from('tarifas_aresep')
      .select('*')
      .eq('vigente', true)
      .or(`codigo_ruta.ilike.${q},nombre_ruta.ilike.%${q}%,nombre_fraccionamiento.ilike.%${q}%`)
      .order('codigo_ruta')
      .order('tarifa_regular', { ascending: false })
      .limit(40);
    if (error) throw error;
    return (data || []) as TarifaAresep[];
  }

  async getTarifaAresep(codigoFraccionamiento: string): Promise<TarifaAresep | null> {
    const { data, error } = await this.supabase
      .from('tarifas_aresep').select('*').eq('codigo_fraccionamiento', codigoFraccionamiento).maybeSingle();
    if (error) throw error;
    return data as TarifaAresep | null;
  }

  async deleteRuta(id: string): Promise<void> {
    const { error } = await this.supabase.from('rutas').delete().eq('id', id);
    if (error) throw error;
  }

  // ---- PARADAS ----
  async getParadas(rutaId: string): Promise<Parada[]> {
    const { data, error } = await this.supabase.from('paradas').select('*').eq('ruta_id', rutaId).order('orden');
    if (error) throw error;
    return data as Parada[];
  }

  async createParada(parada: Partial<Parada>): Promise<Parada> {
    const { data, error } = await this.supabase.from('paradas').insert(parada).select().single();
    if (error) throw error;
    return data as Parada;
  }

  async deleteParada(id: string): Promise<void> {
    const { error } = await this.supabase.from('paradas').delete().eq('id', id);
    if (error) throw error;
  }

  // ---- BUSES ----
  async getBuses(empresaId: string): Promise<Bus[]> {
    const { data, error } = await this.supabase
      .from('buses')
      .select('*, ruta:rutas(nombre, color), chofer:profiles(nombre_completo)')
      .eq('empresa_id', empresaId)
      .order('placa');
    if (error) throw error;
    return data as Bus[];
  }

  async createBus(bus: Partial<Bus>): Promise<Bus> {
    const { data, error } = await this.supabase.from('buses').insert(bus).select().single();
    if (error) throw error;
    return data as Bus;
  }

  async updateBus(id: string, updates: Partial<Bus>): Promise<Bus> {
    const { data, error } = await this.supabase.from('buses').update(updates).eq('id', id).select().single();
    if (error) throw error;
    return data as Bus;
  }

  // Color o modelo propio para algunas unidades (null = que sigan a la
  // flota). Devuelve los ids que cambiaron: RLS deja afuera los que no son de
  // la empresa sin dar error.
  async personalizarBuses(
    busIds: string[],
    cambios: { color_bus?: string | null; modelo_bus?: string | null },
  ): Promise<string[]> {
    if (busIds.length === 0 || Object.keys(cambios).length === 0) return [];
    const { data, error } = await this.supabase
      .from('buses')
      .update(cambios)
      .in('id', busIds)
      .select('id');
    if (error) throw error;
    return (data ?? []).map(b => b.id as string);
  }

  // "Toda la flota": ninguna unidad conserva un color o modelo propio en lo
  // que se cambió.
  async quitarPersonalizacionDeBuses(empresaId: string, campos: ('color_bus' | 'modelo_bus')[]): Promise<void> {
    for (const campo of campos) {
      const { error } = await this.supabase
        .from('buses')
        .update({ [campo]: null })
        .eq('empresa_id', empresaId)
        .not(campo, 'is', null);
      if (error) throw error;
    }
  }

  async deleteBus(id: string): Promise<void> {
    const { error } = await this.supabase.from('buses').delete().eq('id', id);
    if (error) throw error;
  }

  // ---- CHOFERES ----
  async getChoferes(empresaId: string): Promise<UserProfile[]> {
    const { data, error } = await this.supabase
      .from('profiles')
      .select('*')
      .eq('empresa_id', empresaId)
      .eq('rol', 'chofer')
      .order('nombre_completo');
    if (error) throw error;
    return data as UserProfile[];
  }

  // Las cuentas de la empresa se crean en el servidor (función crear-cuenta):
  // Supabase exige captcha en cualquier registro hecho desde el navegador.
  async createChofer(email: string, password: string, nombre: string): Promise<void> {
    await this.crearCuenta(email, password, nombre, 'chofer');
  }

  private async crearCuenta(email: string, password: string, nombre: string, rol: 'chofer' | 'admin_empresa'): Promise<void> {
    await this.invocar('crear-cuenta', { email, password, nombre, rol });
  }

  private async invocar(funcion: string, body: Record<string, unknown>): Promise<void> {
    const { data, error } = await this.supabase.functions.invoke(funcion, { body });
    if (error) {
      // Con un estado de error, invoke solo dice "non-2xx": el motivo real
      // ("ya existe una cuenta…") viene en el cuerpo de la respuesta.
      const motivo = await (error as { context?: Response }).context?.json?.().catch(() => null);
      throw new Error(motivo?.error || 'No se pudo completar. Probá de nuevo.');
    }
    if (data?.error) throw new Error(data.error);
  }

  async updateChofer(id: string, updates: Partial<UserProfile>): Promise<void> {
    const { error } = await this.supabase.from('profiles').update(updates).eq('id', id);
    if (error) throw error;
  }

  // El borrado real y el reseteo de contraseña tocan auth.users, que
  // requiere la service_role key — no puede hacerse desde el navegador con
  // la anon key, por eso pasa por la edge function manage-chofer.
  async deleteChofer(id: string): Promise<void> {
    await this.invocar('manage-chofer', { choferId: id, action: 'delete' });
  }

  async resetChoferPassword(id: string, newPassword: string): Promise<void> {
    await this.invocar('manage-chofer', { choferId: id, action: 'reset_password', newPassword });
  }

  // ---- MI EQUIPO (otras cuentas admin_empresa de la misma empresa) ----
  // La misma policy que ya deja a admin_empresa crear/editar choferes de su
  // empresa ("Empresa admin manage own staff profiles") no restringe el rol
  // que se puede asignar, así que crear/ver/editar un teammate admin_empresa
  // funciona con el mismo mecanismo, sin migración nueva.
  async getEquipo(empresaId: string): Promise<UserProfile[]> {
    const { data, error } = await this.supabase
      .from('profiles')
      .select('*')
      .eq('empresa_id', empresaId)
      .eq('rol', 'admin_empresa')
      .order('nombre_completo');
    if (error) throw error;
    return data as UserProfile[];
  }

  async createEquipoMiembro(email: string, password: string, nombre: string): Promise<void> {
    await this.crearCuenta(email, password, nombre, 'admin_empresa');
  }

  async updateEquipoMiembro(id: string, updates: Partial<UserProfile>): Promise<void> {
    const { data, error } = await this.supabase.from('profiles').update(updates).eq('id', id).select('id');
    if (error) throw error;
    if (!data || data.length === 0) throw new Error('Sin permiso para editar este administrador todavía');
  }

  // Borrar y restablecer usan la misma función que los choferes.
  async deleteEquipoMiembro(id: string): Promise<void> {
    await this.invocar('manage-chofer', { choferId: id, action: 'delete' });
  }

  async resetEquipoPassword(id: string, newPassword: string): Promise<void> {
    await this.invocar('manage-chofer', { choferId: id, action: 'reset_password', newPassword });
  }

  // ---- ALERTAS GPS ----
  async getAnomalousLocations(empresaId: string): Promise<BusLocation[]> {
    const { data, error } = await this.supabase
      .from('bus_locations')
      .select('*, bus:buses!inner(placa, numero_unidad, ruta:rutas(nombre, color), empresa_id)')
      .eq('anomalo', true)
      .eq('bus.empresa_id', empresaId)
      .order('timestamp', { ascending: false })
      .limit(50);
    if (error) throw error;
    return data as BusLocation[];
  }

  async dismissAnomaly(id: string): Promise<void> {
    const { error } = await this.supabase.from('bus_locations').update({ anomalo: false }).eq('id', id);
    if (error) throw error;
  }

  // ---- CALIFICACIONES DE SUS RUTAS ----
  // Lectura pública por RLS (ver ChoferService.getCalificacionesDelBus): solo
  // hacen falta las estrellas para el promedio del resumen.
  async getCalificacionesDeRutas(rutaIds: string[]): Promise<{ estrellas: number }[]> {
    if (!rutaIds.length) return [];
    const { data, error } = await this.supabase
      .from('calificaciones')
      .select('estrellas')
      .in('ruta_id', rutaIds);
    if (error) throw error;
    return (data || []) as { estrellas: number }[];
  }

  // ---- ÚLTIMA SEÑAL DE CADA BUS ----
  // Para el tablero de flota y para sembrar el mapa al abrir el panel: Realtime
  // solo avisa de los puntos NUEVOS, así que sin esto un bus que ya venía
  // transmitiendo aparecía recién con su próximo punto. Mismo recorte por ids
  // que ChoferService.getUbicacionesFlota (ver el porqué ahí).
  // El informe de un período (días en hora de Costa Rica): ver informe_empresa.
  async getInforme(desde: string, hasta: string): Promise<InformeEmpresa> {
    const { data, error } = await this.supabase.rpc('informe_empresa', { p_desde: desde, p_hasta: hasta });
    if (error) throw error;
    return data as InformeEmpresa;
  }

  // Pasajeros con Buxci que subieron a los buses de la empresa en el período
  // (detectados por el mapa, anónimos): totales por hora, ruta y bus.
  async getPasajerosABordo(desde: string, hasta: string): Promise<PasajerosABordo> {
    const { data, error } = await this.supabase.rpc('pasajeros_a_bordo_empresa', { p_desde: desde, p_hasta: hasta });
    if (error) throw error;
    return data as PasajerosABordo;
  }

  // El recorrido de un bus en un día (hora de Costa Rica), un punto cada 20 s.
  async getRecorrido(busId: string, dia: string): Promise<{ latitud: number; longitud: number; velocidad: number; ts: string }[]> {
    const { data, error } = await this.supabase.rpc('recorrido_bus', { p_bus_id: busId, p_dia: dia });
    if (error) throw error;
    return (data || []) as any[];
  }

  async getUltimasSenales(busIds: string[]): Promise<BusLocation[]> {
    if (!busIds.length) return [];
    const { data, error } = await this.supabase
      // 14 días (lo que guarda la base): por defecto la función mira solo los
      // últimos 15 minutos, y un bus que transmitió ayer figuraba como que nunca.
      .rpc('latest_bus_locations', { p_max_age_minutes: 14 * 24 * 60 })
      .select('bus_id, latitud, longitud, velocidad, timestamp')
      .in('bus_id', busIds);
    if (error) throw error;
    return (data || []) as unknown as BusLocation[];
  }

  // ---- REPORTES DE BUGS ----
  async getReportes(empresaId: string): Promise<ReporteBug[]> {
    const { data, error } = await this.supabase
      .from('reportes_bugs')
      .select('*')
      .eq('empresa_id', empresaId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data as ReporteBug[];
  }

  async createReporte(empresaId: string, autorId: string, titulo: string, descripcion: string): Promise<void> {
    const { error } = await this.supabase.from('reportes_bugs').insert({
      empresa_id: empresaId, autor_id: autorId, titulo, descripcion,
    });
    if (error) throw error;
  }

  // ---- EMERGENCIAS (botón de pánico del chofer) ----
  // Mismo tipo de fila que un reporte normal (titulo='Emergencia'), pero
  // separado en su propia sección: se pierde entre los "Atraso"/"Bus
  // averiado" de la lista general y necesita verse de inmediato.
  async getEmergencias(empresaId: string): Promise<ReporteBug[]> {
    // reportes_bugs tiene dos FK hacia profiles (autor_id y respondido_por),
    // así que "profiles" solo no alcanza -- PostgREST no puede adivinar cuál
    // de las dos usar y devuelve error (PGRST201) en vez de datos. Hay que
    // nombrar la FK explícita. Esto tumbaba TODO el panel de empresa: esta
    // consulta va en el mismo Promise.all que choferes/buses/rutas.
    const { data, error } = await this.supabase
      .from('reportes_bugs')
      .select('*, autor:profiles!reportes_bugs_autor_id_fkey(nombre_completo)')
      .eq('empresa_id', empresaId)
      .eq('titulo', 'Emergencia')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data as ReporteBug[];
  }

  async resolverEmergencia(id: string): Promise<void> {
    // Sin .select() acá, un UPDATE bloqueado por RLS no da error: Postgres
    // simplemente actualiza 0 filas y Supabase lo reporta como éxito. Con
    // .select() se puede detectar ese caso (data vacío) y avisar de verdad
    // en vez de mostrar "resuelta" cuando en la base sigue pendiente.
    const { data, error } = await this.supabase
      .from('reportes_bugs')
      .update({ estado: 'resuelto' })
      .eq('id', id)
      .select('id');
    if (error) throw error;
    if (!data || data.length === 0) throw new Error('Sin permiso para resolver este reporte');
  }

  // Todas las pendientes de una vez. Devuelve los ids que de verdad cambiaron:
  // el filtro por estado deja afuera las que otra persona ya resolvió en el
  // medio, y RLS deja afuera las que no son de la empresa.
  async resolverEmergencias(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const { data, error } = await this.supabase
      .from('reportes_bugs')
      .update({ estado: 'resuelto' })
      .in('id', ids)
      .eq('estado', 'pendiente')
      .select('id');
    if (error) throw error;
    return (data ?? []).map(r => r.id as string);
  }

  // ---- FACTURAS ----
  // Devuelve [] en vez de lanzar si la tabla todavía no existe (migración
  // pendiente de aplicar): esta consulta va adentro de un Promise.all en
  // loadData() del panel de empresa, así que si tira error acá se cae TODO
  // el resto del panel (choferes, buses, rutas...) aunque esos datos estén
  // perfectamente bien -- eso fue lo que hizo parecer que un chofer había
  // desaparecido cuando en realidad nunca se tocó.
  async getFacturas(empresaId: string): Promise<Factura[]> {
    const { data, error } = await this.supabase
      .from('facturas')
      .select('*, plan:planes(nombre), empresa:empresas(nombre, cedula_juridica)')
      .eq('empresa_id', empresaId)
      .order('fecha', { ascending: false });
    if (error) return [];
    return data as Factura[];
  }

  // ---- AVISOS DEL SISTEMA ----
  async getAvisosActivos(): Promise<AvisoSistema[]> {
    const { data, error } = await this.supabase
      .from('avisos_sistema')
      .select('*')
      .eq('activo', true)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data as AvisoSistema[];
  }

  // ---- HORARIOS ----
  async getHorarios(rutaId: string): Promise<Horario[]> {
    const { data, error } = await this.supabase.from('horarios').select('*').eq('ruta_id', rutaId);
    if (error) throw error;
    return data as Horario[];
  }

  async saveHorario(horario: Partial<Horario>): Promise<void> {
    const { error } = await this.supabase.from('horarios').upsert(horario);
    if (error) throw error;
  }

  async deleteHorario(id: string): Promise<void> {
    const { error } = await this.supabase.from('horarios').delete().eq('id', id);
    if (error) throw error;
  }

  // ---- HORARIO_SALIDAS (reemplaza a HORARIOS: horas exactas, no rango) ----
  async getHorarioSalidas(rutaId: string): Promise<HorarioSalida[]> {
    const { data, error } = await this.supabase.from('horario_salidas').select('*').eq('ruta_id', rutaId).order('hora');
    if (error) throw error;
    return data as HorarioSalida[];
  }

  async addHorarioSalida(rutaId: string, dia: string, hora: string): Promise<HorarioSalida> {
    const { data, error } = await this.supabase.from('horario_salidas').insert({ ruta_id: rutaId, dia, hora }).select().single();
    if (error) throw error;
    return data as HorarioSalida;
  }

  async deleteHorarioSalida(id: string): Promise<void> {
    const { error } = await this.supabase.from('horario_salidas').delete().eq('id', id);
    if (error) throw error;
  }

  // ---- PLANES ----
  // No hay pasarela de pago real: "comprar" un plan crea una solicitud
  // pendiente que JIRB confirma manualmente (misma pantalla que ya usa para
  // asignar planes hoy).
  async getPlanes(): Promise<Plan[]> {
    const { data, error } = await this.supabase.from('planes').select('*').eq('activo', true).order('precio_mensual');
    if (error) throw error;
    return data as Plan[];
  }

  async getMiSuscripcion(empresaId: string): Promise<Suscripcion | null> {
    const { data, error } = await this.supabase
      .from('suscripciones')
      .select('*, plan:planes(*)')
      .eq('empresa_id', empresaId)
      .maybeSingle();
    if (error) throw error;
    return data as Suscripcion | null;
  }

  async getSolicitudPlanPendiente(empresaId: string): Promise<SolicitudPlan | null> {
    const { data, error } = await this.supabase
      .from('solicitudes_plan')
      .select('*, plan:planes(nombre)')
      .eq('empresa_id', empresaId)
      .eq('estado', 'pendiente')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data as SolicitudPlan | null;
  }

  async solicitarPlan(empresaId: string, planId: string): Promise<void> {
    const { error } = await this.supabase.from('solicitudes_plan').insert({ empresa_id: empresaId, plan_id: planId });
    if (error) throw error;
  }

  // ---- STATS ----
  async getStats(empresaId: string): Promise<{ buses: number; rutas: number; choferes: number; busesEnRuta: number }> {
    const [buses, rutas, choferes] = await Promise.all([
      this.supabase.from('buses').select('id, estado').eq('empresa_id', empresaId),
      this.supabase.from('rutas').select('id').eq('empresa_id', empresaId),
      this.supabase.from('profiles').select('id').eq('empresa_id', empresaId).eq('rol', 'chofer'),
    ]);

    const busData = (buses.data || []) as { id: string; estado: string }[];
    return {
      buses: busData.length,
      rutas: (rutas.data || []).length,
      choferes: (choferes.data || []).length,
      busesEnRuta: busData.filter(b => b.estado === 'en_ruta').length,
    };
  }

  // ---- PERFIL DE LA EMPRESA ----
  async getEmpresa(id: string): Promise<Empresa> {
    const { data, error } = await this.supabase.from('empresas').select('*').eq('id', id).single();
    if (error) throw error;
    return data as Empresa;
  }

  // Requiere la policy de UPDATE para admin_empresa en la tabla empresas
  // (migración pendiente de aplicar) -- sin ella, RLS bloquea el UPDATE en
  // silencio (204 sin cambiar nada), por eso se pide .select() para
  // detectar ese caso igual que en resolverEmergencia().
  // El logo va al balde público `logos`, en la carpeta empresas/<id>/: la
  // política de Storage solo deja subir a la carpeta de la propia empresa
  // (migración logos_por_empresa). Antes el panel pedía una URL, y una imagen
  // de otro dominio la bloquea la CSP (img-src), así que nunca se veía.
  async subirLogoEmpresa(empresaId: string, archivo: File): Promise<string> {
    const ext = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as Record<string, string>)[archivo.type];
    if (!ext) throw new Error('El logo tiene que ser PNG, JPG o WebP.');
    const ruta = `empresas/${empresaId}/${crypto.randomUUID()}.${ext}`;
    const { error } = await this.supabase.storage.from('logos')
      .upload(ruta, archivo, { contentType: archivo.type, upsert: false });
    if (error) throw error;
    return this.supabase.storage.from('logos').getPublicUrl(ruta).data.publicUrl;
  }

  async updateEmpresa(id: string, updates: Partial<Empresa>): Promise<void> {
    const { data, error } = await this.supabase.from('empresas').update(updates).eq('id', id).select('id');
    if (error) throw error;
    if (!data || data.length === 0) throw new Error('Sin permiso para actualizar los datos de la empresa');
  }

  // ---- VIAJES RECIENTES (para el gráfico de Inicio) ----
  async getViajesRecientes(empresaId: string, dias = 7): Promise<Viaje[]> {
    const desde = new Date();
    desde.setDate(desde.getDate() - (dias - 1));
    desde.setHours(0, 0, 0, 0);
    const { data, error } = await this.supabase
      .from('viajes')
      .select('id, bus_id, chofer_id, ruta_id, inicio, fin, estado, distancia_km')
      .gte('inicio', desde.toISOString())
      .order('inicio', { ascending: true });
    if (error) return [];
    return data as Viaje[];
  }

  // ---- NOTIFICACIONES A LOS PASAJEROS ----
  // Llegan solo a quien marcó esta empresa como favorita. La policy de insert
  // exige que empresa_id sea la propia y que autor_id sea auth.uid(), así que
  // ambos se mandan explícitos y no se pueden falsear desde el navegador.
  async getNotificaciones(empresaId: string): Promise<NotificacionEmpresa[]> {
    const { data, error } = await this.supabase
      .from('notificaciones_empresa')
      .select('*, ruta:rutas(nombre, color), bus:buses(placa, numero_unidad)')
      .eq('empresa_id', empresaId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    return (data || []) as NotificacionEmpresa[];
  }

  async crearNotificacion(input: {
    empresaId: string;
    autorId: string;
    tipo: TipoNotificacion;
    titulo: string;
    mensaje: string;
    rutaId?: string | null;
    busId?: string | null;
  }): Promise<void> {
    const { error } = await this.supabase.from('notificaciones_empresa').insert({
      empresa_id: input.empresaId,
      autor_id: input.autorId,
      tipo: input.tipo,
      titulo: input.titulo,
      mensaje: input.mensaje,
      ruta_id: input.rutaId || null,
      bus_id: input.busId || null,
    });
    if (error) throw error;
  }

  // Un aviso ya entregado no se edita, solo se retira: cambiarle el texto a
  // espaldas de quien ya lo leyó es peor que borrarlo. Por eso no hay
  // updateNotificacion — y tampoco hay policy de UPDATE que lo permita.
  async deleteNotificacion(id: string): Promise<void> {
    const { error } = await this.supabase.from('notificaciones_empresa').delete().eq('id', id);
    if (error) throw error;
  }

  // Cuánta gente sigue a la empresa, para saber a cuántos les va a llegar.
  // Va por RPC y no por un select sobre favoritos_empresa porque eso le
  // entregaría a la empresa los user_id de sus seguidores; la función devuelve
  // el número y nada más.
  async contarSeguidores(empresaId: string): Promise<number> {
    const { data, error } = await this.supabase.rpc('contar_seguidores_empresa', { p_empresa_id: empresaId });
    if (error) return 0;
    return (data as number) || 0;
  }

  // ---- REPORTE MENSUAL (PDF) ----
  // `desde`/`hasta` en formato ISO (hasta es exclusivo). El RLS de viajes ya
  // scopea a los buses de esta empresa solo, no hace falta filtrar por
  // empresa_id acá.
  async getViajesDelMes(desde: string, hasta: string): Promise<(Viaje & { ruta?: { nombre: string; precio: number | null } })[]> {
    const { data, error } = await this.supabase
      .from('viajes')
      .select('id, distancia_km, estado, inicio, ruta:rutas(nombre, precio)')
      .gte('inicio', desde)
      .lt('inicio', hasta);
    if (error) return [];
    return data as any;
  }

  async getReportesDelMes(empresaId: string, desde: string, hasta: string): Promise<ReporteBug[]> {
    const { data, error } = await this.supabase
      .from('reportes_bugs')
      .select('id, titulo, estado, created_at')
      .eq('empresa_id', empresaId)
      .gte('created_at', desde)
      .lt('created_at', hasta);
    if (error) return [];
    return data as ReporteBug[];
  }

  // ---- MENSAJES A CHOFERES ----
  // El chofer ya tenía cómo avisarle cosas a la empresa (incidente, pánico);
  // esto es el camino inverso, uno a uno, no un aviso general.
  async enviarMensajeChofer(choferId: string, empresaId: string, autorId: string, mensaje: string): Promise<void> {
    const { error } = await this.supabase.from('mensajes_chofer').insert({
      chofer_id: choferId, empresa_id: empresaId, autor_id: autorId, mensaje,
    });
    if (error) throw error;
  }
}

export interface PasajerosABordo {
  total: number;
  minutos_promedio: number | null;
  por_hora: { hora: number; n: number }[];
  por_ruta: { id: string; nombre: string; color: string | null; n: number }[];
  por_bus: { id: string; placa: string; unidad: string | null; n: number }[];
}

export interface InformeEmpresa {
  totales: { completados: number; cancelados: number; abiertos: number; horas: number; km: number };
  puntualidad: { comparables: number; a_tiempo: number; tarde: number; temprano: number };
  por_dia: { dia: string; completados: number; cancelados: number }[];
  por_ruta: { id: string; nombre: string; color: string | null; completados: number; cancelados: number; horas: number; comparables: number; a_tiempo: number }[];
  por_chofer: { id: string; nombre: string; completados: number; cancelados: number; horas: number; km: number; comparables: number; a_tiempo: number }[];
}

export interface ConfigAlertas {
  avisar_sin_senal: boolean;
  sin_senal_seg: number;
  avisar_atraso: boolean;
  atraso_min: number;
  avisar_ruta_sin_bus: boolean;
  avisar_bus_sin_chofer: boolean;
  avisar_gps: boolean;
  avisar_sin_precio: boolean;
  sonido: boolean;
}

// Los mismos defaults que la tabla: lo que el panel hacía antes de que se
// pudiera configurar.
export const ALERTAS_DEFECTO: ConfigAlertas = {
  avisar_sin_senal: true, sin_senal_seg: 45,
  avisar_atraso: false, atraso_min: 10,
  avisar_ruta_sin_bus: true, avisar_bus_sin_chofer: true,
  avisar_gps: true, avisar_sin_precio: true,
  sonido: false,
};

export interface ClaveApi {
  id: string;
  nombre: string;
  prefijo: string;
  created_at: string;
  ultimo_uso: string | null;
  revocada_at: string | null;
}

export interface MetricasSector {
  viajes_por_bus: number | null;
  cancelados_pct: number | null;
  puntualidad_pct: number | null;
}

export interface ComparativoSector {
  mia: MetricasSector | null;
  empresas_comparadas: number;
  // null cuando hay menos de 3 empresas más con viajes en el período.
  sector: (MetricasSector & { con_puntualidad: number }) | null;
}
