import { Component, ElementRef, OnInit, OnDestroy } from '@angular/core';
import { supabaseClient } from '../../../core/supabase-client';
import { esc, colorSeguro } from '../../../core/utils/html';
import { suscribirCambios } from '../../../core/utils/live';
import { Router } from '@angular/router';
import * as maplibregl from 'maplibre-gl';
import { RealtimeChannel } from '@supabase/supabase-js';
import { environment } from '../../../../environments/environment';
import { AlertController, LoadingController, ToastController, ModalController } from '@ionic/angular';
import { SupabaseService } from '../../../core/services/supabase.service';
import { AdminJirbService, CorreosAuth, MetricasNegocio } from '../../../core/services/admin-jirb.service';
import { logError } from '../../../core/utils/log';
import { UserProfile } from '../../../core/models/user-profile.model';
import { Empresa, Bus, Ruta } from '../../../core/models/transport.model';
import { Calificacion, Viaje, ActivityLog, SystemConfig, Plan, Suscripcion, ReporteBug, AvisoSistema, Anuncio, SolicitudPlan, Factura } from '../../../core/models/features.model';
import { BusLocation } from '../../../core/models/transport.model';
import { createMap, htmlMarkerEl, distanceToPolylineMeters, set3DEnabled } from '../../../core/utils/maplibre';
import type { Feature, LineString } from 'geojson';
import { AvisoFormComponent } from './aviso-form.component';
import { ResponderReporteComponent } from './responder-reporte.component';
import { AnuncioFormComponent } from './anuncio-form.component';
import { descargarFacturaPDF } from '../../../core/utils/factura-pdf';
import { REGLA_CLAVE, claveValida, generarClaveTemporal } from '../../../core/utils/clave';

interface AccionAtencion { texto: string; estilo: 'pri' | 'sec' | 'ghost'; hacer: () => void; }

// Una tarjeta de "Requiere tu atención" (mismo formato que en el panel de
// empresa).
interface Atencion {
  clave: string;
  tipo: string;
  grave?: boolean;
  cuando?: string | null;
  ruta?: Ruta | null;
  titulo: string;
  texto: string;
  acciones: AccionAtencion[];
}

@Component({
  selector: 'app-admin-dashboard',
  templateUrl: './admin-dashboard.page.html',
  styleUrls: ['./admin-dashboard.page.scss', '../../../shared/consola/consola.scss'],
  standalone: false,
})
export class AdminDashboardPage implements OnInit, OnDestroy {
  private adminMap: maplibregl.Map | null = null;
  private adminBusMarkers = new Map<string, maplibregl.Marker>();
  private realtimeChannel: RealtimeChannel | null = null;
  // Canal de datos, independiente del canal del mapa en vivo.
  private liveChannel: RealtimeChannel | null = null;
  profile: UserProfile | null = null;
  activeTab = 'overview';
  loading = true;

  // ---- Buscador de bus ----
  busSearchQuery = '';

  // ---- Capa de calor de anomalías ----
  showAnomalyHeatmap = false;

  // ---- Estela de recorrido ----
  trailBusPlaca: string | null = null;
  private trailLoading = false;

  // ---- Desvío de ruta ----
  private readonly ROUTE_DEVIATION_METERS = 300;

  // ---- Clustering ----
  private adminClusterMarkers: maplibregl.Marker[] = [];
  private readonly CLUSTER_PIXEL_RADIUS = 46;
  private clusterMoveHandler: (() => void) | null = null;
  // Identifica el pedido de mapa vigente. createMap() tarda 1-3 s en cargar el
  // estilo, y en ese rato se puede pedir otro (cambio de pestana), asi que hace
  // falta saber cual de los dos sigue siendo el bueno cuando resuelvan.
  private mapInitToken = 0;
  private clusterDebounce: any = null;

  // ---- Time-lapse histórico ----
  historicalMode = false;
  historicalDate = new Date().toISOString().slice(0, 10);
  readonly todayStr = new Date().toISOString().slice(0, 10);
  historicalMinute = 480;
  isPlaying = false;
  historicalLoading = false;
  private historicalByBus = new Map<string, { lat: number; lng: number; t: number; placa: string; color: string }[]>();
  private historicalMarkers = new Map<string, maplibregl.Marker>();
  private playbackInterval: any = null;
  // En teléfono el menú es un cajón encima del contenido: abierto de entrada
  // tapaba la pantalla y había que cerrarlo antes de ver nada.
  sidebarOpen = window.innerWidth > 768;

  // Agrupado por lo que JIRB viene a hacer: mirar la operación en vivo,
  // controlar lo que se reporta y atender el negocio. Mismo esqueleto que el
  // panel de empresa (ver shared/consola).
  readonly menuGrupos = [
    { titulo: 'Operación', items: [
      { id: 'overview', icon: 'grid-outline', label: 'Resumen' },
      { id: 'mapa', icon: 'map-outline', label: 'Mapa en vivo' },
      { id: 'buses', icon: 'bus-outline', label: 'Flota' },
      { id: 'rutas', icon: 'git-branch-outline', label: 'Rutas' },
      { id: 'paradas', icon: 'location-outline', label: 'Paradas municipales' },
      { id: 'empresas', icon: 'business-outline', label: 'Empresas' },
    ]},
    { titulo: 'Control', items: [
      { id: 'emergencias', icon: 'alert-circle-outline', label: 'Emergencias' },
      { id: 'alertas', icon: 'warning-outline', label: 'Alertas GPS' },
      { id: 'viajes', icon: 'swap-horizontal-outline', label: 'Viajes' },
      { id: 'calificaciones', icon: 'star-outline', label: 'Reseñas' },
      { id: 'reportes', icon: 'bug-outline', label: 'Reportes' },
    ]},
    { titulo: 'Negocio', items: [
      { id: 'solicitudes', icon: 'mail-outline', label: 'Solicitudes' },
      { id: 'planes', icon: 'card-outline', label: 'Planes' },
      { id: 'facturas', icon: 'receipt-outline', label: 'Facturas' },
      { id: 'avisos', icon: 'megaphone-outline', label: 'Avisos' },
      { id: 'publicidad', icon: 'film-outline', label: 'Publicidad' },
      { id: 'usuarios', icon: 'people-outline', label: 'Usuarios' },
    ]},
    { titulo: 'Sistema', items: [
      { id: 'logs', icon: 'document-text-outline', label: 'Actividad' },
      { id: 'config', icon: 'settings-outline', label: 'Configuración' },
    ]},
  ];

  cuentaNav(id: string): number | null {
    switch (id) {
      case 'mapa': return this.stats.busesEnRuta;
      case 'buses': return this.buses.length;
      case 'rutas': return this.rutas.length;
      case 'empresas': return this.empresas.length;
      case 'alertas': return this.anomalias.length;
      default: return null;
    }
  }

  // En teléfono: tres destinos fijos abajo y "Más" abre el menú completo.
  readonly TABS_TELEFONO = ['overview', 'mapa', 'empresas'];
  get enMas(): boolean { return !this.TABS_TELEFONO.includes(this.activeTab); }
  abrirMas() { this.sidebarOpen = true; }

  stats = {
    totalEmpresas: 0, totalRutas: 0, totalBuses: 0, totalChoferes: 0,
    totalPasajeros: 0, busesEnRuta: 0, totalCalificaciones: 0, promedioGeneral: 0,
  };

  empresas: Empresa[] = [];
  rutas: Ruta[] = [];
  buses: Bus[] = [];
  users: UserProfile[] = [];
  calificaciones: Calificacion[] = [];

  viajes: Viaje[] = [];
  logs: ActivityLog[] = [];
  configItems: SystemConfig[] = [];
  liveLocations: BusLocation[] = [];
  anomalias: BusLocation[] = [];
  planes: Plan[] = [];
  suscripciones: Suscripcion[] = [];
  suscripcionMap = new Map<string, Suscripcion>();
  solicitudes: any[] = [];
  reportes: ReporteBug[] = [];
  avisos: AvisoSistema[] = [];
  anuncios: Anuncio[] = [];
  solicitudesPlan: SolicitudPlan[] = [];
  facturas: Factura[] = [];

  filteredUsers: UserProfile[] = [];
  userRoleFilter = 'todos';
  userSearch = '';

  constructor(
    private supabase: SupabaseService,
    private admin: AdminJirbService,
    private router: Router,
    private alertCtrl: AlertController,
    private loadingCtrl: LoadingController,
    private toastCtrl: ToastController,
    private modalCtrl: ModalController,
    private elRef: ElementRef<HTMLElement>,
  ) {}

  // Ionic calcula --offset-top a partir de un ion-header que esta pagina
  // nunca tiene, pero tras la transicion de pagina desde /auth/login esa
  // cuenta queda pegada en la altura completa del viewport (bug propio de
  // Ionic) -- duplicando el alto real de .inner-scroll y corriendo todo el
  // contenido, mapa incluido, una pantalla entera hacia arriba. Ionic lo fija
  // via inline style (mayor especificidad que cualquier regla en el SCSS del
  // componente), asi que hay que pisarlo igual, por JS.
  private fixContentOffset() {
    const ic = this.elRef.nativeElement.querySelector('ion-content') as HTMLElement | null;
    if (!ic) return;
    ic.style.setProperty('--offset-top', '0px');
    ic.style.setProperty('--offset-bottom', '0px');
  }

  async ngOnInit() {
    // Tambien se sale con Escape, y en ese caso no pasa por toggleMapFullscreen():
    // sin escuchar el evento, el icono quedaria mostrando el estado anterior.
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    this.fixContentOffset();
    this.relojTimer = setInterval(() => this.ahora = Date.now(), 5000);
    try {
      this.profile = await this.supabase.getProfile();
      await this.loadData();
    } catch (e) {
      // El finally apaga el spinner pase lo que pase, así que sin esto un fallo
      // a mitad de loadData dejaba el panel dibujado a medias y con toda la
      // pinta de haber cargado bien.
      logError('JIRB: no se pudo cargar el panel', e);
      await this.showToast('No se pudieron cargar todos los datos del panel', 'danger');
    } finally {
      // En el finally y no en el try: si la primera carga falla (red caída), el
      // panel igual queda suscrito, y el primer cambio que llegue reintenta.
      this.iniciarDatosEnVivo();
      this.loading = false;
      if (this.activeTab === 'overview') {
        setTimeout(() => { this.fixContentOffset(); this.initAdminMap('admin-map-overview'); }, 150);
      }
    }
  }

  async loadData() {
    const [stats, empresas, rutas, buses, users, calificaciones, viajes, logs, config, liveLocations, anomalias, planes, suscripciones, solicitudes, reportes, avisos, anuncios, solicitudesPlan, facturas, correosAuth] = await Promise.all([
      this.admin.getGlobalStats(),
      this.admin.getEmpresas(),
      this.admin.getAllRutas(),
      this.admin.getAllBuses(),
      this.admin.getAllUsers(),
      this.admin.getAllCalificaciones(),
      this.admin.getViajes(),
      this.admin.getLogs(),
      this.admin.getConfig(),
      this.admin.getAllLiveLocations(),
      this.admin.getAnomalousLocations(),
      this.admin.getPlanes(),
      this.admin.getSuscripciones(),
      this.admin.getSolicitudes(),
      this.admin.getReportes(),
      this.admin.getAvisos(),
      this.admin.getAnuncios(),
      this.admin.getSolicitudesPlanPendientes(),
      this.admin.getFacturas(),
      this.admin.getCorreosAuth24h(),
    ]);
    // Aparte del Promise.all: si las métricas fallan, el resto del panel carga igual.
    this.admin.getMetricasNegocio().then(m => this.metricas = m);
    this.stats = stats;
    this.empresas = empresas;
    this.rutas = rutas;
    this.buses = buses;
    this.users = users;
    this.calificaciones = calificaciones;
    this.viajes = viajes;
    this.logs = logs;
    this.configItems = config;
    this.liveLocations = liveLocations;
    this.anomalias = anomalias;
    this.planes = planes;
    this.suscripciones = suscripciones;
    this.solicitudes = solicitudes;
    this.reportes = reportes;
    this.avisos = avisos;
    this.anuncios = anuncios;
    this.solicitudesPlan = solicitudesPlan;
    this.facturas = facturas;
    this.correosAuth = correosAuth;
    this.suscripcionMap.clear();
    for (const s of suscripciones) {
      this.suscripcionMap.set(s.empresa_id, s);
    }
    this.applyUserFilter();
    this.armarSenales();
    this.armarAtencion();
  }

  // ---- RESUMEN ----
  // Reloj de la pantalla: con él avanzan "hace 12 s" y la hora del encabezado.
  ahora = Date.now();
  private relojTimer: any = null;
  atencion: Atencion[] = [];
  // En teléfono se ven las dos primeras; el resto, a pedido.
  atencionAbierta = false;
  // Última posición de cada bus, por id. La arma loadData y la mantiene al día
  // el canal de Realtime del mapa.
  senales: Record<string, BusLocation> = {};
  readonly FLOTA_MAX = 8;
  readonly BITACORA_MAX = 6;
  private readonly SENAL_VIEJA_MS = 45000;
  private readonly ORDEN_ESTADO: Record<string, number> = { en_ruta: 0, activo: 1, mantenimiento: 2, inactivo: 3 };

  get flota(): Bus[] {
    return [...this.buses].sort((a, b) =>
      (this.ORDEN_ESTADO[a.estado] ?? 4) - (this.ORDEN_ESTADO[b.estado] ?? 4) || a.placa.localeCompare(b.placa));
  }

  private senalFresca(b: Bus): BusLocation | null {
    const s = this.senales[b.id];
    return s && this.ahora - Date.parse(s.timestamp) <= this.SENAL_VIEJA_MS ? s : null;
  }

  // Color más palabra (ver .bx-estado). Un bus "en ruta" que dejó de mandar
  // posición no se pinta verde: es justo el que hay que mirar.
  estadoClase(b: Bus): string {
    switch (b.estado) {
      case 'en_ruta': {
        const s = this.senalFresca(b);
        if (!s) return 'bx-estado--alerta';
        return (s.velocidad || 0) < 3 ? 'bx-estado--detenido' : 'bx-estado--ruta';
      }
      case 'mantenimiento': return 'bx-estado--taller';
      case 'inactivo': return 'bx-estado--inactivo';
      default: return '';
    }
  }

  estadoTexto(b: Bus): string {
    switch (b.estado) {
      case 'en_ruta': {
        const s = this.senalFresca(b);
        if (!s) return 'Sin señal';
        return (s.velocidad || 0) < 3 ? 'Detenido' : 'En ruta';
      }
      case 'activo': return 'Disponible';
      case 'mantenimiento': return 'En taller';
      case 'inactivo': return 'Inactivo';
      default: return b.estado;
    }
  }

  velocidadDe(b: Bus): number | null {
    if (b.estado !== 'en_ruta') return null;
    const s = this.senalFresca(b);
    return s ? Math.round(s.velocidad || 0) : null;
  }

  senalDe(b: Bus): string {
    const s = this.senales[b.id];
    const ts = s ? Date.parse(s.timestamp) : NaN;
    return isNaN(ts) ? '—' : this.edad(ts);
  }

  get ultimaSenal(): string | null {
    const ts = Object.values(this.senales).map(s => Date.parse(s.timestamp)).filter(t => !isNaN(t));
    return ts.length ? this.edad(Math.max(...ts)) : null;
  }

  get fechaHora(): string {
    const d = new Date(this.ahora);
    const dia = new Intl.DateTimeFormat('es-CR', { weekday: 'short', day: 'numeric', month: 'short' })
      .format(d).replace(/\./g, '').replace(',', '');
    const hora = new Intl.DateTimeFormat('es-CR', { hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
    return `${dia} · ${hora}`.toUpperCase();
  }

  horaDe(iso: string): string {
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '—'
      : new Intl.DateTimeFormat('es-CR', { hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  }

  // "12 s", "4 min", "3 h", "2 d": la edad de algo, corta, para columnas.
  private edad(ts: number): string {
    const seg = Math.max(0, Math.round((this.ahora - ts) / 1000));
    if (seg < 60) return `${seg} s`;
    const min = Math.round(seg / 60);
    if (min < 60) return `${min} min`;
    const h = Math.round(min / 60);
    if (h < 48) return `${h} h`;
    return `${Math.round(h / 24)} d`;
  }

  private hace(iso: string | null | undefined): string | null {
    const ts = iso ? Date.parse(iso) : NaN;
    return isNaN(ts) ? null : 'hace ' + this.edad(ts);
  }

  private listaNatural(partes: string[]): string {
    if (partes.length <= 1) return partes[0] || '';
    return partes.slice(0, -1).join(', ') + ' y ' + partes[partes.length - 1];
  }

  get iniciales(): string {
    const p = (this.profile?.nombre_completo || '').trim().split(/\s+/).filter(Boolean);
    return ((p[0]?.[0] || '') + (p[1]?.[0] || '')).toUpperCase() || '·';
  }

  // ---- Indicadores ----
  get segmentosFlota(): string[] { return this.flota.map(b => b.estado); }

  get restoFlota(): string {
    const n = (e: string) => this.buses.filter(b => b.estado === e).length;
    const partes = ([
      [n('activo'), 'disponible', 'disponibles'],
      [n('mantenimiento'), 'en taller', 'en taller'],
      [n('inactivo'), 'inactivo', 'inactivos'],
    ] as [number, string, string][]).filter(([c]) => c > 0).map(([c, uno, varios]) => `${c} ${c === 1 ? uno : varios}`);
    if (this.buses.length === 0) return 'Todavía no hay buses';
    return partes.length ? partes.join(' · ') : 'Toda la flota está en ruta';
  }

  get viajesSemana(): number { return this.viajesPorDia.reduce((s, d) => s + d.count, 0); }
  get maxViajesDia(): number { return Math.max(1, ...this.viajesPorDia.map(d => d.count)); }

  get hallazgoViajes(): string {
    const dias = this.viajesPorDia;
    if (!this.viajesSemana) return 'Ninguno en los últimos 7 días';
    const hoy = dias[dias.length - 1];
    const mejor = dias.reduce((m, d) => d.count > m.count ? d : m, dias[0]);
    if (mejor === hoy) return `Hoy es el mejor día, con ${hoy.count}`;
    return `Hoy ${hoy.count} · el mejor día, el ${mejor.label} con ${mejor.count}`;
  }

  get promedioTexto(): string | null {
    if (!this.calificaciones.length) return null;
    const p = this.calificaciones.reduce((s, c) => s + c.estrellas, 0) / this.calificaciones.length;
    return p.toLocaleString('es-CR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }

  get repartoCalificacion(): { estrellas: number; n: number }[] {
    return [5, 4, 3, 2, 1]
      .map(e => ({ estrellas: e, n: this.calificaciones.filter(c => c.estrellas === e).length }))
      .filter(r => r.n > 0);
  }

  get notaCalificacion(): string {
    const n = this.calificaciones.length;
    if (!n) return 'Todavía sin reseñas';
    return `${n} ${n === 1 ? 'reseña' : 'reseñas'} · ` + this.repartoCalificacion.map(r => `${r.n} de ${r.estrellas}★`).join(', ');
  }

  // ---- MÉTRICAS DEL NEGOCIO ----
  metricas: MetricasNegocio | null = null;

  colones(n: number | null | undefined): string {
    return '₡' + new Intl.NumberFormat('es-CR', { maximumFractionDigits: 0 }).format(n || 0);
  }

  get notaMrr(): string {
    const m = this.metricas;
    if (!m) return '';
    const n = m.empresas_que_pagan ?? 0;
    const partes = [n ? `De ${n} ${n === 1 ? 'empresa activa' : 'empresas activas'} con plan` : 'Ninguna empresa activa con plan'];
    if (m.mrr_en_prueba) partes.push(`${this.colones(m.mrr_en_prueba)} más si convierten las de prueba`);
    return partes.join(' · ') + ' · sin IVA';
  }

  get notaSuscripciones(): string {
    const m = this.metricas;
    if (!m) return '';
    const p: string[] = [];
    if (m.vencen_30d) p.push(`${m.vencen_30d} vence${m.vencen_30d === 1 ? '' : 'n'} en 30 días`);
    if (m.bajas_30d) p.push(`${m.bajas_30d} baja${m.bajas_30d === 1 ? '' : 's'} en 30 días`);
    if (m.empresas_sin_plan) p.push(`${m.empresas_sin_plan} sin plan`);
    return p.length ? p.join(' · ') : 'Sin vencimientos ni bajas en 30 días';
  }

  get ingresosMeses(): { mes: string; monto: number }[] {
    // Siempre los últimos 6 meses, con 0 los que no facturaron, para que las
    // barras se lean como una serie de tiempo y no salten meses.
    const porMes = new Map((this.metricas?.ingresos_por_mes || []).map(x => [x.mes, Number(x.monto) || 0]));
    const hoy = new Date();
    return Array.from({ length: 6 }, (_, i) => {
      const d = new Date(hoy.getFullYear(), hoy.getMonth() - 5 + i, 1);
      const mes = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      return { mes, monto: porMes.get(mes) || 0 };
    });
  }

  get maxIngresoMes(): number { return Math.max(1, ...this.ingresosMeses.map(x => x.monto)); }
  get totalIngresos6m(): number { return this.ingresosMeses.reduce((s, x) => s + x.monto, 0); }

  esActiva(e: Empresa): boolean { return e.estado === 'activo' || e.estado === 'activa'; }

  get empresasActivas(): number { return this.empresas.filter(e => this.esActiva(e)).length; }

  get notaEmpresas(): string {
    const inactivas = this.empresas.filter(e => !this.esActiva(e));
    if (!this.empresas.length) return 'Todavía no hay empresas';
    if (!inactivas.length) return 'Todas activas';
    return this.listaNatural(inactivas.slice(0, 2).map(e => e.nombre))
      + (inactivas.length > 2 ? ` y ${inactivas.length - 2} más` : '')
      + (inactivas.length === 1 ? ', inactiva' : ', inactivas');
  }

  get lineaEnOrden(): string {
    const partes: string[] = [];
    if (!this.pendingEmergenciasJirb) partes.push('Sin emergencias abiertas');
    if (!this.anomalias.length) partes.push('sin alertas de GPS');
    if (!this.pendingReportes) partes.push('sin reportes por responder');
    const t = partes.join(' · ');
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  // ---- Requiere tu atención ----
  // Lo que pide una decisión de JIRB, de lo más grave a lo menos. Se arma
  // después de cada carga: las acciones son funciones y no tiene sentido
  // rehacerlas en cada ciclo de Angular.
  private armarAtencion() {
    const lista: Atencion[] = [];

    const emerg = this.emergenciasJirb.filter(r => r.estado === 'pendiente');
    if (emerg.length) {
      const e = emerg[0];
      const quien = e.empresa?.nombre || 'una empresa';
      lista.push({
        clave: 'emergencia', tipo: 'Emergencia', grave: true, cuando: this.hace(e.created_at),
        titulo: emerg.length === 1 ? `Botón de pánico en ${quien}` : `${emerg.length} emergencias sin resolver`,
        texto: emerg.length === 1
          ? `${e.autor?.nombre_completo || 'Un chofer'} la activó. La empresa la cierra desde su panel.`
          : `La última, de ${quien}.`,
        acciones: [{ texto: 'Ver emergencias', estilo: 'pri', hacer: () => this.switchTab('emergencias') }],
      });
    }

    const solic = this.solicitudes.filter(s => s.estado === 'pendiente');
    if (solic.length) {
      const nombres = solic.slice(0, 2).map(s => s.nombre_empresa);
      lista.push({
        clave: 'solicitudes', tipo: 'Alta de empresa', cuando: this.hace(solic[solic.length - 1]?.created_at),
        titulo: solic.length === 1 ? `${solic[0].nombre_empresa} espera aprobación` : `${solic.length} empresas esperan aprobación`,
        texto: solic.length === 1
          ? `${solic[0].nombre_contacto || 'Sin contacto'} · ${solic[0].email || 'sin correo'}`
          : this.listaNatural(nombres) + (solic.length > 2 ? ` y ${solic.length - 2} más.` : '.'),
        acciones: [
          { texto: 'Revisar', estilo: 'pri', hacer: () => this.switchTab('solicitudes') },
        ],
      });
    }

    if (this.solicitudesPlan.length) {
      const s = this.solicitudesPlan[0];
      const emp = (s as any).empresa;
      lista.push({
        clave: 'plan', tipo: 'Cambio de plan', cuando: this.hace(s.created_at),
        titulo: this.solicitudesPlan.length === 1
          ? `${emp?.nombre || 'Una empresa'} pide el plan ${(s as any).plan?.nombre || ''}`.trim()
          : `${this.solicitudesPlan.length} empresas piden cambiar de plan`,
        texto: 'El cambio se aplica a mano: no hay pasarela de pago.',
        acciones: [this.solicitudesPlan.length === 1 && emp
          ? { texto: 'Revisar', estilo: 'sec', hacer: () => this.changePlan(emp) }
          : { texto: 'Ver solicitudes', estilo: 'sec', hacer: () => this.switchTab('planes') }],
      });
    }

    const abiertos = this.reportesNoEmergencia.filter(r => r.estado === 'pendiente');
    if (abiertos.length) {
      const r = abiertos[0];
      lista.push({
        clave: 'reporte', tipo: 'Reporte abierto', cuando: this.hace(r.created_at),
        titulo: abiertos.length === 1 ? `“${r.titulo}”` : `${abiertos.length} reportes sin responder`,
        texto: abiertos.length === 1
          ? `${r.empresa?.nombre || 'Una empresa'}: ${r.descripcion}`.slice(0, 140)
          : `El más reciente: “${r.titulo}”, de ${r.empresa?.nombre || 'una empresa'}.`,
        acciones: [abiertos.length === 1
          ? { texto: 'Responder', estilo: 'sec', hacer: () => this.responderReporte(r) }
          : { texto: 'Ver reportes', estilo: 'sec', hacer: () => this.switchTab('reportes') }],
      });
    }

    const vencidas = this.suscripciones.filter(s => s.estado === 'vencida'
      || (s.estado === 'activa' && !!s.fecha_fin && Date.parse(s.fecha_fin) < this.ahora));
    if (vencidas.length) {
      const s = vencidas[0];
      lista.push({
        clave: 'vencida', tipo: 'Suscripción vencida', grave: true,
        titulo: vencidas.length === 1 ? (s.empresa?.nombre || 'Una empresa') : `${vencidas.length} suscripciones vencidas`,
        texto: vencidas.length === 1 ? `Venció el plan ${s.plan?.nombre || ''}.`.replace(' .', '.') : this.listaNatural(vencidas.slice(0, 3).map(v => v.empresa?.nombre || '—')) + '.',
        acciones: [{ texto: 'Ver planes', estilo: 'sec', hacer: () => this.switchTab('planes') }],
      });
    }

    // Resend gratis manda hasta 100 por día. Pasado el tope, nadie nuevo puede
    // confirmar su cuenta ni recuperar la contraseña hasta el día siguiente.
    const c = this.correosAuth;
    if (c && c.total >= this.CORREOS_AVISO) {
      lista.push({
        clave: 'correos', tipo: 'Correos de la app', grave: c.total >= c.limite * 0.9,
        titulo: `${c.total} de ${c.limite} correos en las últimas 24 horas`,
        texto: `${c.confirmaciones} para confirmar cuentas y ${c.recuperaciones} de contraseña nueva. Al llegar a ${c.limite}, Resend deja de mandarlos hasta el día siguiente: conviene pasar a Brevo (300 por día, gratis) o a Resend Pro.`,
        acciones: [
          { texto: 'Abrir Resend', estilo: 'pri', hacer: () => window.open('https://resend.com/emails', '_blank', 'noopener') },
          { texto: 'Ver detalle', estilo: 'sec', hacer: () => this.switchTab('config') },
        ],
      });
    }

    if (this.anomalias.length) {
      const a = this.anomalias[0];
      lista.push({
        clave: 'gps', tipo: 'Alerta de GPS', cuando: this.hace(a.timestamp),
        titulo: this.anomalias.length === 1 ? `Un salto raro en el GPS de ${(a.bus as any)?.placa || 'un bus'}` : `${this.anomalias.length} saltos de GPS sin revisar`,
        texto: 'Posiciones que implican más de 200 km/h desde la anterior: señal mala o un GPS falseado.',
        acciones: [{ texto: 'Revisar', estilo: 'sec', hacer: () => this.switchTab('alertas') }],
      });
    }

    this.atencion = lista;
  }

  trackAtencion = (_: number, a: Atencion) => a.clave;
  trackBus = (_: number, b: Bus) => b.id;

  private armarSenales() {
    const s: Record<string, BusLocation> = {};
    for (const l of this.liveLocations) s[l.bus_id] = l;
    this.senales = s;
  }

  private registrarSenal(loc: BusLocation) {
    const previa = this.senales[loc.bus_id];
    if (previa && Date.parse(previa.timestamp) > Date.parse(loc.timestamp)) return;
    this.senales = { ...this.senales, [loc.bus_id]: { ...previa, ...loc, bus: previa?.bus } as BusLocation };
  }

  switchTab(tab: string) {
    if (window.innerWidth <= 768) this.sidebarOpen = false;
    this.activeTab = tab;
    if (tab === 'mapa') {
      setTimeout(() => this.initAdminMap('admin-map'), 150);
    }
    if (tab === 'overview') {
      setTimeout(() => this.initAdminMap('admin-map-overview'), 150);
    }
    if (tab === 'config') {
      this.cargarEstadoTarifas();
      this.admin.getCorreosAuth24h().then(c => this.correosAuth = c);
    }
  }

  // ---- CORREOS DE LA APP ----
  correosAuth: CorreosAuth | null = null;
  // Desde cuántos correos en 24 h aparece el aviso en "Requiere tu atención".
  readonly CORREOS_AVISO = 70;

  // ---- TARIFAS DE ARESEP ----
  estadoTarifas: { ultima_ok: string | null; filas: number | null; rutas_actualizadas: number | null; error: string | null; enlazadas: number } | null = null;
  sincronizandoTarifas = false;

  async cargarEstadoTarifas() {
    try {
      this.estadoTarifas = await this.admin.getEstadoTarifas();
    } catch (e) {
      logError('leer el estado de las tarifas ARESEP', e);
    }
  }

  async sincronizarTarifas() {
    if (this.sincronizandoTarifas) return;
    this.sincronizandoTarifas = true;
    try {
      const r = await this.admin.sincronizarTarifas();
      this.showToast(`Listo: ${r.filas.toLocaleString('es-CR')} tarifas al día, ${r.rutas_actualizadas} rutas con precio nuevo`);
    } catch (e: any) {
      logError('sincronizar tarifas ARESEP', e);
      this.showToast(e?.message || 'No se pudieron actualizar las tarifas', 'danger');
    }
    await this.cargarEstadoTarifas();
    this.sincronizandoTarifas = false;
  }

  toggleSidebar() { this.sidebarOpen = !this.sidebarOpen; }

  // ---- OVERVIEW WIDGETS (computed from already-loaded data) ----

  get busEstadoBreakdown(): { estado: string; label: string; color: string; count: number; pct: number; dash: string; offset: number }[] {
    const total = this.buses.length;
    const order = ['activo', 'en_ruta', 'inactivo', 'mantenimiento'];
    const circumference = 2 * Math.PI * 48;
    let offsetAcc = 0;
    const rows: { estado: string; label: string; color: string; count: number; pct: number; dash: string; offset: number }[] = [];
    for (const estado of order) {
      const count = this.buses.filter(b => b.estado === estado).length;
      if (count === 0) continue;
      const pct = total > 0 ? Math.round((count / total) * 100) : 0;
      const segLength = total > 0 ? (count / total) * circumference : 0;
      rows.push({
        estado,
        label: this.getBusStatusLabel(estado),
        color: this.getBusStatusColor(estado),
        count, pct,
        dash: `${segLength} ${circumference - segLength}`,
        offset: -offsetAcc,
      });
      offsetAcc += segLength;
    }
    return rows;
  }

  get empresaPlanBreakdown(): { plan: string; label: string; color: string; count: number; pct: number }[] {
    const total = this.empresas.length;
    if (total === 0) return [];
    const byPlan = new Map<string, number>();
    for (const e of this.empresas) {
      const plan = this.getEmpresaPlan(e.id);
      byPlan.set(plan, (byPlan.get(plan) || 0) + 1);
    }
    return Array.from(byPlan.entries()).map(([plan, count]) => ({
      plan, label: plan,
      color: this.getPlanColorByName(plan),
      count, pct: Math.round((count / total) * 100),
    }));
  }

  private getPlanColorByName(name: string): string {
    if (name === 'Enterprise') return '#ff5722';
    if (name === 'Pro') return '#9c27b0';
    if (name === 'Básico') return '#2196f3';
    return '#9aa5b4';
  }

  get viajesPorDia(): { label: string; count: number; x: number; y: number }[] {
    const days: { label: string; count: number }[] = [];
    const today = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const count = this.viajes.filter(v => {
        const vd = new Date(v.inicio);
        return vd.toDateString() === d.toDateString();
      }).length;
      days.push({ label: d.toLocaleDateString('es-CR', { day: '2-digit', month: 'short' }), count });
    }
    const max = Math.max(1, ...days.map(d => d.count));
    const chartW = 320, chartH = 140, padX = 10, padY = 14;
    return days.map((d, i) => ({
      ...d,
      x: padX + (i * (chartW - padX * 2)) / (days.length - 1),
      y: chartH - padY - (d.count / max) * (chartH - padY * 2),
    }));
  }

  get viajesChartPoints(): string {
    return this.viajesPorDia.map(p => `${p.x},${p.y}`).join(' ');
  }

  get viajesChartFillPoints(): string {
    const pts = this.viajesPorDia;
    if (pts.length === 0) return '';
    const first = pts[0], last = pts[pts.length - 1];
    return `${first.x},140 ${this.viajesChartPoints} ${last.x},140`;
  }

  getLogIcon(accion: string): string {
    const a = (accion || '').toLowerCase();
    if (a.includes('eliminar') || a.includes('rechazar')) return 'trash-outline';
    if (a.includes('crear') || a.includes('aprobar')) return 'add-circle-outline';
    if (a.includes('cambiar') || a.includes('actualizar') || a.includes('asignar')) return 'sync-outline';
    return 'information-circle-outline';
  }

  getLogColor(accion: string): string {
    const a = (accion || '').toLowerCase();
    if (a.includes('eliminar') || a.includes('rechazar')) return '#f44336';
    if (a.includes('crear') || a.includes('aprobar')) return '#00c853';
    if (a.includes('cambiar') || a.includes('actualizar') || a.includes('asignar')) return '#2196f3';
    return '#9aa5b4';
  }


  // Cede al navegador hasta que el contenedor reporte un alto plausible. Techo
  // de ~1s en fotogramas: si algo sale mal se sigue igual y el mapa se crea
  // como antes, que es peor pero no peor que no crearlo.
  private async waitForRealSize(el: HTMLElement, minHeight = 100): Promise<void> {
    for (let i = 0; i < 60; i++) {
      if (el.clientWidth > 0 && el.clientHeight >= minHeight) return;
      await new Promise(r => requestAnimationFrame(() => r(null)));
    }
  }

  private async initAdminMap(elementId: string) {
    const token = ++this.mapInitToken;
    if (this.adminMap) { this.adminMap.remove(); this.adminMap = null; }
    this.trailBusPlaca = null;
    this.exitHistoricalMode(false);
    this.adminClusterMarkers.forEach(m => m.remove());
    this.adminClusterMarkers = [];
    this.clusterMoveHandler = null;

    const el = document.getElementById(elementId);
    if (!el) return;

    // MapLibre calcula la proyeccion con el tamano que mide al construirse. Si
    // mide un alto transitorio -- el *ngIf acaba de insertar el div, el layout
    // todavia no asento -- centra la camara sobre ESE tamano. El canvas despues
    // se estira por CSS a los 260/640px declarados y los tiles se ven, pero la
    // proyeccion ya quedo mal: con un contenedor medido en ~2px, fitBounds
    // dejaba al bus en y=1px, o sea todos los marcadores apilados contra el
    // borde superior y saliendose por arriba.
    // Esperar a que el alto sea real es la unica forma de no depender de un
    // setTimeout adivinado.
    await this.waitForRealSize(el);
    if (token !== this.mapInitToken) return;

    // Mismo estilo "rico" (edificios 3D, relieve, cielo, POIs) que el mapa
    // de pasajero y el dashboard de empresa, en vez del dataviz-dark plano.
    const map = await createMap({
      container: elementId,
      center: [-84.0907, 9.9281],
      zoom: 10,
      style: 'streets-v2-dark',
      threeD: true,
      pitch: 50,
      // El mapa vive dentro de una página con scroll: sin gestos
      // cooperativos la rueda hace zoom en vez de bajar la página.
      cooperativeGestures: true,
    });
    // Antes esto decia `if (this.adminMap !== null)`, o sea: ganaba el primer
    // mapa en resolver, no el ultimo en pedirse. Entrando al panel y tocando
    // "Mapa en vivo" antes de que terminara de cargar el mapa del resumen, el
    // del resumen resolvia primero y se quedaba con this.adminMap -- aunque su
    // <div> ya no existiera, borrado por el *ngIf -- y el del mapa en vivo se
    // eliminaba a si mismo al ver el lugar ocupado. Resultado: el mapa en vivo
    // quedaba en blanco. Con el token gana el ultimo pedido, que es el que
    // corresponde a la pestana que el usuario esta mirando.
    if (token !== this.mapInitToken) { try { map.remove(); } catch {} return; }
    this.adminMap = map;
    // createMap siempre entrega el mapa en 3D, asi que el estado del boton
    // arranca acordado con lo que se ve, incluso al recrear el mapa al
    // cambiar de pestana.
    this.is3D = true;
    // Con brújula: girado el mapa con dos dedos, un toque lo vuelve al norte.
    map.addControl(new maplibregl.NavigationControl({ showCompass: true, visualizePitch: true }), 'top-right');

    // Los buses son marcadores HTML: para que crezcan al acercarse (de cerca
    // un ícono de 28 px se perdía entre las calles) se les pasa la escala por
    // una variable CSS del contenedor, que heredan.
    const escalarBuses = () => {
      const z = map.getZoom();
      const escala = z <= 15 ? 1 : Math.min(1.8, 1 + (z - 15) * 0.2);
      map.getContainer().style.setProperty('--bus-escala', escala.toFixed(2));
    };
    escalarBuses();
    map.on('zoom', escalarBuses);


    // El contenedor de la pestaña "Mapa en vivo" recién aparece por el
    // *ngIf al cambiar de tab: MapLibre mide su tamaño en el momento de
    // crearse, y si el layout todavía no asentó, se queda con una
    // proyección calculada sobre un tamaño chico o transitorio. El canvas
    // se estira por CSS igual, pero centro/zoom quedan mal — por eso el
    // mapa terminaba mostrando una región random en vez de Costa Rica.
    setTimeout(() => this.adminMap?.resize(), 100);
    setTimeout(() => this.adminMap?.resize(), 400);

    this.adminBusMarkers.forEach(m => m.remove());
    this.adminBusMarkers.clear();

    for (const loc of this.liveLocations) {
      this.addAdminBusMarker(loc);
    }

    if (this.liveLocations.length > 0) {
      const bounds = this.liveLocations.reduce(
        (b, l) => b.extend([l.longitud, l.latitud]),
        new maplibregl.LngLatBounds([this.liveLocations[0].longitud, this.liveLocations[0].latitud], [this.liveLocations[0].longitud, this.liveLocations[0].latitud]),
      );
      // maxZoom es imprescindible, no un ajuste fino: la caja se siembra con
      // un solo punto (LngLatBounds(p, p)), asi que con UN bus transmitiendo
      // -- o con varios estacionados en la misma terminal -- queda de area
      // cero. fitBounds calcula entonces el zoom para encuadrar algo de
      // tamano cero, o sea infinito, y termina clavado en el maximo (22). A
      // ese nivel no existen tiles y, con pitch 50 y relieve 3D, la camara
      // queda metida bajo la superficie del terreno: el mapa se veia vacio.
      this.adminMap.fitBounds(bounds, { padding: 40, duration: 0, maxZoom: 15 });
    }

    if (this.showAnomalyHeatmap) this.renderAnomalyHeatmap();

    // Re-agrupar buses cercanos en un solo marker con contador cada vez que
    // cambia el zoom: a nivel país, varios buses de una misma terminal caen
    // literalmente unos sobre otros y se hacen imposibles de tocar.
    this.clusterMoveHandler = () => {
      clearTimeout(this.clusterDebounce);
      this.clusterDebounce = setTimeout(() => this.recomputeClusters(), 120);
    };
    this.adminMap.on('zoomend', this.clusterMoveHandler);
    this.adminMap.on('moveend', this.clusterMoveHandler);
    setTimeout(() => this.recomputeClusters(), 500);

    // El mapa se reconstruye al cambiar de pestaña; sin soltar el canal
    // anterior, sb.channel('admin-live-map') devuelve el mismo canal ya
    // suscripto y el nuevo .on() tira "cannot add callbacks after
    // subscribe()" — las actualizaciones en vivo dejaban de llegar desde la
    // segunda vez que se visitaba una pestaña con mapa.
    if (this.realtimeChannel) {
      supabaseClient().removeChannel(this.realtimeChannel);
      this.realtimeChannel = null;
    }
    this.startMapRealtime();
  }


  private addAdminBusMarker(loc: BusLocation) {
    if (!this.adminMap) return;
    const busInfo = loc.bus as any;
    const color = busInfo?.ruta?.color || '#00c853';
    const deviated = this.isBusDeviated(loc);

    if (this.adminBusMarkers.has(loc.bus_id)) {
      const marker = this.adminBusMarkers.get(loc.bus_id)!;
      marker.setLngLat([loc.longitud, loc.latitud]);
      marker.getElement().classList.toggle('deviated', deviated);
      marker.getPopup()?.setHTML(this.busPopupHtml(busInfo, loc, deviated));
      return;
    }

    const el = htmlMarkerEl('admin-bus-marker', `<div class="admin-bus-icon" style="background:${colorSeguro(color)}"><svg viewBox="0 0 24 24" fill="white" width="12" height="12"><path d="M4 16c0 .88.39 1.67 1 2.22V20c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h8v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1.78c.61-.55 1-1.34 1-2.22V6c0-3.5-3.58-4-8-4s-8 .5-8 4v10zm3.5 1c-.83 0-1.5-.67-1.5-1.5S6.67 14 7.5 14s1.5.67 1.5 1.5S8.33 17 7.5 17zm9 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm1.5-6H6V6h12v5z"/></svg></div>`);
    if (deviated) el.classList.add('deviated');
    // Clic en el bus dibuja su estela de las últimas horas — independiente
    // del popup, que Marker.setPopup ya engancha a este mismo click.
    el.addEventListener('click', () => this.showBusTrail(loc.bus_id, busInfo?.placa || 'Bus'));

    const popup = new maplibregl.Popup({ offset: 16, closeButton: false })
      .setHTML(this.busPopupHtml(busInfo, loc, deviated));
    const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
      .setLngLat([loc.longitud, loc.latitud])
      .setPopup(popup)
      .addTo(this.adminMap);

    this.adminBusMarkers.set(loc.bus_id, marker);
  }

  private busPopupHtml(busInfo: any, loc: BusLocation, deviated: boolean): string {
    const warn = deviated ? `<br><span style="color:#f44336;font-weight:700">⚠ Fuera de ruta trazada</span>` : '';
    return `<b>${esc(busInfo?.placa || 'Bus')}</b><br>${esc(busInfo?.ruta?.nombre || 'Sin ruta')}<br>${esc(Math.round(Number(loc.velocidad) || 0))} km/h${warn}`;
  }

  // `ruta.geometria` se guarda en formato Leaflet [lat, lng]; la función de
  // distancia trabaja en [lng, lat] como el resto de MapLibre.
  private isBusDeviated(loc: BusLocation): boolean {
    const geometria = (loc.bus as any)?.ruta?.geometria as [number, number][] | null;
    if (!geometria || geometria.length < 2) return false;
    const routeLngLat = geometria.map(([la, ln]) => [ln, la] as [number, number]);
    return distanceToPolylineMeters(loc.longitud, loc.latitud, routeLngLat) > this.ROUTE_DEVIATION_METERS;
  }

  private startMapRealtime() {
    const sb = supabaseClient();
    this.realtimeChannel = sb.channel('admin-live-map')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'bus_locations' }, (payload) => {
        const loc = payload.new as BusLocation;
        this.registrarSenal(loc);
        // En modo histórico los markers en pantalla son de otro día; una
        // llegada en vivo no debe pisarlos.
        if (this.historicalMode) return;
        this.addAdminBusMarker(loc);
      })
      .subscribe();
  }

  // ---- BUSCADOR DE BUS POR PLACA ----
  searchBus() {
    const q = this.busSearchQuery.trim().toLowerCase();
    if (!q || !this.adminMap) return;
    const match = this.liveLocations.find(l => ((l.bus as any)?.placa || '').toLowerCase().includes(q));
    if (!match) {
      this.showToast('Ningún bus con esa placa está transmitiendo ahora', 'warning');
      return;
    }
    this.adminMap.flyTo({ center: [match.longitud, match.latitud], zoom: 15, duration: 1200 });
    setTimeout(() => this.adminBusMarkers.get(match.bus_id)?.togglePopup(), 1300);
  }

  clearBusSearch() { this.busSearchQuery = ''; }

  // ---- CAPA DE CALOR DE ANOMALÍAS ----

  // El mapa nace en 3D (threeD: true en initAdminMap) pero no habia forma de
  // volver a 2D: el relieve y los edificios estorban para leer posiciones a
  // escala de pais, que es como se usa esta pantalla.
  is3D = true;


  // Pantalla completa al estilo de un video: el boton vive en una esquina del
  // propio mapa, no en la caja de controles de MapLibre ni en la barra de
  // arriba. Tiene que estar DENTRO de .live-map-container, porque en pantalla
  // completa todo lo que quede fuera de ese elemento desaparece -- incluida la
  // barra de herramientas. Si el boton viviera alli, la unica salida seria
  // Escape.
  mapFullscreen = false;

  private onFullscreenChange = () => {
    this.mapFullscreen = !!document.fullscreenElement;
  };

  toggleMapFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    // Se agranda el contenedor y no el div del mapa: la leyenda y el panel de
    // recorrido son hermanos absolutos dentro de el y si no se quedarian fuera.
    const wrap = document.getElementById('admin-map')?.closest('.live-map-container') as HTMLElement | null;
    wrap?.requestFullscreen().catch(() => {});
  }

  toggle3D() {
    if (!this.adminMap) return;
    this.is3D = !this.is3D;
    set3DEnabled(this.adminMap, this.is3D, true);
  }

  toggleAnomalyHeatmap() {
    this.showAnomalyHeatmap = !this.showAnomalyHeatmap;
    if (this.showAnomalyHeatmap) this.renderAnomalyHeatmap();
    else this.removeAnomalyHeatmap();
  }

  private renderAnomalyHeatmap() {
    if (!this.adminMap || !this.adminMap.isStyleLoaded() || this.anomalias.length === 0) return;
    const data = {
      type: 'FeatureCollection' as const,
      features: this.anomalias.map(a => ({
        type: 'Feature' as const, properties: {},
        geometry: { type: 'Point' as const, coordinates: [a.longitud, a.latitud] },
      })),
    };
    try {
      const source = this.adminMap.getSource('anomaly-heat') as maplibregl.GeoJSONSource | undefined;
      if (source) {
        source.setData(data as any);
        return;
      }
      this.adminMap.addSource('anomaly-heat', { type: 'geojson', data: data as any });
      this.adminMap.addLayer({
        id: 'anomaly-heat-layer', type: 'heatmap', source: 'anomaly-heat',
        paint: {
          'heatmap-weight': 1,
          'heatmap-intensity': 1.2,
          'heatmap-color': [
            'interpolate', ['linear'], ['heatmap-density'],
            0, 'rgba(0,0,0,0)',
            0.2, 'rgba(33,150,243,0.5)',
            0.4, 'rgba(0,200,83,0.6)',
            0.6, 'rgba(255,193,7,0.7)',
            1, 'rgba(244,67,54,0.9)',
          ],
          'heatmap-radius': 35,
          'heatmap-opacity': 0.75,
        },
      });
    } catch { /* estilo sin cargar todavía: se reintenta en el próximo initAdminMap */ }
  }

  private removeAnomalyHeatmap() {
    if (!this.adminMap) return;
    try {
      if (this.adminMap.getLayer('anomaly-heat-layer')) this.adminMap.removeLayer('anomaly-heat-layer');
      if (this.adminMap.getSource('anomaly-heat')) this.adminMap.removeSource('anomaly-heat');
    } catch {}
  }

  // ---- ESTELA DE RECORRIDO ----
  async showBusTrail(busId: string, placa: string) {
    if (!this.adminMap || this.trailLoading || this.historicalMode) return;
    this.trailLoading = true;
    try {
      const since = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      const points = await this.admin.getBusTrail(busId, since);
      if (points.length < 2) {
        this.showToast(`${placa} no tiene suficiente recorrido reciente para trazar`, 'warning');
        return;
      }
      const coords = points.map(p => [p.longitud, p.latitud]);
      const data: Feature<LineString> = {
        type: 'Feature', properties: {},
        geometry: { type: 'LineString', coordinates: coords },
      };
      if (this.adminMap.getSource('bus-trail')) {
        (this.adminMap.getSource('bus-trail') as maplibregl.GeoJSONSource).setData(data as any);
      } else if (this.adminMap.isStyleLoaded()) {
        this.adminMap.addSource('bus-trail', { type: 'geojson', data: data as any });
        this.adminMap.addLayer({
          id: 'bus-trail-glow', type: 'line', source: 'bus-trail',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#00e5ff', 'line-width': 10, 'line-opacity': 0.15 },
        });
        this.adminMap.addLayer({
          id: 'bus-trail-line', type: 'line', source: 'bus-trail',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#00e5ff', 'line-width': 3, 'line-opacity': 0.9 },
        });
      }
      this.trailBusPlaca = placa;
    } catch {
      this.showToast('No se pudo cargar el recorrido', 'danger');
    } finally {
      this.trailLoading = false;
    }
  }

  clearTrail() {
    if (this.adminMap) {
      try {
        if (this.adminMap.getLayer('bus-trail-glow')) this.adminMap.removeLayer('bus-trail-glow');
        if (this.adminMap.getLayer('bus-trail-line')) this.adminMap.removeLayer('bus-trail-line');
        if (this.adminMap.getSource('bus-trail')) this.adminMap.removeSource('bus-trail');
      } catch {}
    }
    this.trailBusPlaca = null;
  }

  // ---- CLUSTERING ----
  // Agrupamiento manual en espacio de pantalla: los markers de bus son HTML
  // custom (para el ícono/color/popup), no una capa de datos de MapLibre, así
  // que el clustering nativo (`cluster: true` en una fuente GeoJSON) no
  // aplica sin perder ese estilo. En su lugar, cada vez que cambia el
  // encuadre se proyectan los markers a píxeles y se agrupan a mano los que
  // caen a menos de CLUSTER_PIXEL_RADIUS entre sí.
  private recomputeClusters() {
    if (!this.adminMap) return;
    const map = this.adminMap;

    this.adminClusterMarkers.forEach(m => m.remove());
    this.adminClusterMarkers = [];

    const entries = Array.from(this.adminBusMarkers.entries());
    const points = entries.map(([busId, marker]) => ({
      busId, marker, px: map.project(marker.getLngLat()),
    }));

    const used = new Set<string>();
    const groups: { busId: string; marker: maplibregl.Marker; px: maplibregl.Point }[][] = [];

    for (const p of points) {
      if (used.has(p.busId)) continue;
      const group = [p];
      used.add(p.busId);
      for (const q of points) {
        if (used.has(q.busId)) continue;
        if (Math.hypot(p.px.x - q.px.x, p.px.y - q.px.y) <= this.CLUSTER_PIXEL_RADIUS) {
          group.push(q);
          used.add(q.busId);
        }
      }
      groups.push(group);
    }

    for (const group of groups) {
      if (group.length === 1) {
        group[0].marker.getElement().style.display = '';
        continue;
      }
      group.forEach(g => { g.marker.getElement().style.display = 'none'; });

      const avgLng = group.reduce((s, g) => s + g.marker.getLngLat().lng, 0) / group.length;
      const avgLat = group.reduce((s, g) => s + g.marker.getLngLat().lat, 0) / group.length;

      const el = htmlMarkerEl('admin-cluster-marker', `<div class="admin-cluster-badge">${group.length}</div>`);
      el.addEventListener('click', () => {
        map.easeTo({ center: [avgLng, avgLat], zoom: Math.min(map.getZoom() + 2.5, 18), duration: 500 });
      });
      const clusterMarker = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([avgLng, avgLat])
        .addTo(map);
      this.adminClusterMarkers.push(clusterMarker);
    }
  }

  // ---- TIME-LAPSE HISTÓRICO ----
  toggleHistoricalMode() {
    if (this.historicalMode) {
      this.exitHistoricalMode(true);
    } else {
      this.historicalMode = true;
      this.clearTrail();
      this.loadHistoricalDay();
    }
  }

  exitHistoricalMode(rebuildLive: boolean) {
    this.stopPlayback();
    this.historicalMode = false;
    this.historicalByBus.clear();
    this.historicalMarkers.forEach(m => m.remove());
    this.historicalMarkers.clear();
    if (rebuildLive && this.adminMap) {
      this.adminBusMarkers.forEach(m => { m.getElement().style.display = ''; });
      this.recomputeClusters();
    }
  }

  // Los <input type="date"> nativos, cuando tienen foco, le roban la rueda
  // del mouse al navegador: en vez de scrollear la página cambian la fecha.
  blurTarget(event: Event) {
    (event.target as HTMLElement).blur();
  }

  async loadHistoricalDay() {
    if (!this.adminMap) return;
    this.historicalLoading = true;
    this.stopPlayback();
    this.historicalByBus.clear();
    this.historicalMarkers.forEach(m => m.remove());
    this.historicalMarkers.clear();
    this.adminBusMarkers.forEach(m => { m.getElement().style.display = 'none'; });
    this.adminClusterMarkers.forEach(m => m.remove());
    this.adminClusterMarkers = [];

    try {
      const dayStart = new Date(`${this.historicalDate}T00:00:00`);
      const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
      const rows = await this.admin.getBusLocationsForDay(dayStart.toISOString(), dayEnd.toISOString());

      for (const row of rows) {
        const busInfo = row.bus as any;
        const list = this.historicalByBus.get(row.bus_id) || [];
        list.push({
          lat: row.latitud, lng: row.longitud,
          t: new Date(row.timestamp).getTime(),
          placa: busInfo?.placa || 'Bus',
          color: busInfo?.ruta?.color || '#9c27b0',
        });
        this.historicalByBus.set(row.bus_id, list);
      }

      if (this.historicalByBus.size === 0) {
        this.showToast('Ese día no tiene datos de GPS registrados', 'warning');
      }

      this.historicalMinute = 480;
      this.renderHistoricalAtMinute();
    } catch {
      this.showToast('No se pudo cargar el histórico de ese día', 'danger');
    } finally {
      this.historicalLoading = false;
    }
  }

  onScrub() {
    this.renderHistoricalAtMinute();
  }

  togglePlayback() {
    if (this.isPlaying) { this.stopPlayback(); return; }
    this.isPlaying = true;
    this.playbackInterval = setInterval(() => {
      this.historicalMinute += 1;
      if (this.historicalMinute > 1439) { this.historicalMinute = 1439; this.stopPlayback(); }
      this.renderHistoricalAtMinute();
    }, 120);
  }

  private stopPlayback() {
    this.isPlaying = false;
    if (this.playbackInterval) { clearInterval(this.playbackInterval); this.playbackInterval = null; }
  }

  private renderHistoricalAtMinute() {
    if (!this.adminMap) return;
    const targetT = new Date(`${this.historicalDate}T00:00:00`).getTime() + this.historicalMinute * 60000;
    const seenBusIds = new Set<string>();

    this.historicalByBus.forEach((points, busId) => {
      // Último punto conocido en o antes del instante elegido.
      let latest: typeof points[number] | null = null;
      for (const p of points) {
        if (p.t <= targetT) latest = p;
        else break;
      }
      if (!latest) return;
      seenBusIds.add(busId);

      const existing = this.historicalMarkers.get(busId);
      if (existing) {
        existing.setLngLat([latest.lng, latest.lat]);
      } else {
        const el = htmlMarkerEl('admin-bus-marker', `<div class="admin-bus-icon" style="background:${colorSeguro(latest.color)}"><svg viewBox="0 0 24 24" fill="white" width="12" height="12"><path d="M4 16c0 .88.39 1.67 1 2.22V20c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h8v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1.78c.61-.55 1-1.34 1-2.22V6c0-3.5-3.58-4-8-4s-8 .5-8 4v10zm3.5 1c-.83 0-1.5-.67-1.5-1.5S6.67 14 7.5 14s1.5.67 1.5 1.5S8.33 17 7.5 17zm9 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm1.5-6H6V6h12v5z"/></svg></div>`);
        const popup = new maplibregl.Popup({ offset: 16, closeButton: false }).setHTML(`<b>${esc(latest.placa)}</b>`);
        const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([latest.lng, latest.lat])
          .setPopup(popup)
          .addTo(this.adminMap!);
        this.historicalMarkers.set(busId, marker);
      }
    });

    // Buses que todavía no tenían señal a esta hora del día: sacarlos.
    this.historicalMarkers.forEach((marker, busId) => {
      if (!seenBusIds.has(busId)) { marker.remove(); this.historicalMarkers.delete(busId); }
    });
  }

  formatHistoricalTime(minute: number): string {
    const h = Math.floor(minute / 60).toString().padStart(2, '0');
    const m = (minute % 60).toString().padStart(2, '0');
    return `${h}:${m}`;
  }

  // JIRB ve toda la plataforma: una solicitud de empresa nueva o una
  // emergencia de cualquier empresa tiene que aparecer sin recargar.
  private iniciarDatosEnVivo() {
    if (this.liveChannel) return;
    const sb = supabaseClient();
    this.liveChannel = suscribirCambios(
      sb.channel('jirb-datos'),
      ['reportes_bugs', 'solicitudes_empresa', 'solicitudes_plan', 'empresas',
       'profiles', 'buses', 'rutas', 'paradas', 'viajes', 'boletos',
       'anuncios', 'avisos_sistema', 'facturas', 'suscripciones', 'planes',
       'notificaciones_empresa'],
      () => this.loadData().catch(e => logError('JIRB: refresco en vivo', e)),
    ).subscribe();
  }

  ngOnDestroy() {
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    if (this.liveChannel) supabaseClient().removeChannel(this.liveChannel);
    if (this.relojTimer) clearInterval(this.relojTimer);
    this.stopPlayback();
    if (this.adminMap) this.adminMap.remove();
    if (this.realtimeChannel) {
      const sb = supabaseClient();
      sb.removeChannel(this.realtimeChannel);
    }
  }

  // ---- EMPRESAS ----
  async addEmpresa() {
    const alert = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: 'Nueva empresa',
      inputs: [
        { name: 'nombre', placeholder: 'Nombre de la empresa', type: 'text' },
        { name: 'cedula_juridica', placeholder: 'Cédula jurídica', type: 'text' },
        { name: 'telefono', placeholder: 'Teléfono', type: 'tel' },
        { name: 'email', placeholder: 'Correo', type: 'email' },
      ],
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Crear', handler: async (d) => {
          if (!d.nombre) return false;
          try {
            const emp = await this.admin.createEmpresa({
              nombre: d.nombre, cedula_juridica: d.cedula_juridica || null,
              telefono: d.telefono || null, email: d.email || null, estado: 'activo',
            });
            await this.logAction('Crear empresa', d.nombre, 'empresa', emp.id);
            await this.loadData(); this.showToast('Empresa creada');
          } catch { this.showToast('Error', 'danger'); }
          return true;
        }},
      ],
    });
    await alert.present();
  }

  async toggleEmpresaStatus(empresa: Empresa) {
    const newStatus = empresa.estado === 'activo' ? 'inactivo' : 'activo';
    await this.admin.updateEmpresa(empresa.id, { estado: newStatus });
    await this.loadData();
    this.showToast(`Empresa ${newStatus === 'activo' ? 'activada' : 'desactivada'}`);
  }

  async deleteEmpresa(empresa: Empresa) {
    const alert = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: 'Eliminar empresa',
      message: `¿Eliminar "${empresa.nombre}"? Se borrarán todas sus rutas, buses y datos asociados.`,
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Eliminar', role: 'destructive', handler: async () => {
          try { await this.admin.deleteEmpresa(empresa.id); await this.logAction('Eliminar empresa', empresa.nombre, 'empresa', empresa.id); await this.loadData(); this.showToast('Empresa eliminada'); }
          catch { this.showToast('Error', 'danger'); }
        }},
      ],
    });
    await alert.present();
  }

  // ---- RUTAS ----
  async addRuta() {
    const empresaInputs = this.empresas.map(e => ({
      type: 'radio' as const, label: e.nombre, value: e.id,
    }));

    const step1 = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: 'Seleccionar empresa',
      inputs: empresaInputs,
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Siguiente', handler: (empresaId) => {
          if (!empresaId) return false;
          this.addRutaStep2(empresaId);
          return true;
        }},
      ],
    });
    await step1.present();
  }

  private async addRutaStep2(empresaId: string) {
    const alert = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: 'Nueva ruta',
      inputs: [
        { name: 'nombre', placeholder: 'Nombre de la ruta', type: 'text' },
        { name: 'origen', placeholder: 'Origen', type: 'text' },
        { name: 'destino', placeholder: 'Destino', type: 'text' },
        { name: 'color', placeholder: 'Color (#hex)', type: 'text', value: '#00c853' },
      ],
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Crear', handler: async (d) => {
          if (!d.nombre || !d.origen || !d.destino) return false;
          try {
            await this.admin.createRuta({
              empresa_id: empresaId, nombre: d.nombre, origen: d.origen,
              destino: d.destino, color: d.color || '#00c853', estado: 'activa',
            });
            await this.loadData(); this.showToast('Ruta creada');
          } catch { this.showToast('Error', 'danger'); }
          return true;
        }},
      ],
    });
    await alert.present();
  }

  async toggleRutaStatus(ruta: Ruta) {
    const newStatus = ruta.estado === 'activa' ? 'inactiva' : 'activa';
    await this.admin.updateRuta(ruta.id, { estado: newStatus });
    await this.loadData();
  }

  async deleteRuta(ruta: Ruta) {
    const alert = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: 'Eliminar ruta',
      message: `¿Eliminar "${ruta.nombre}"?`,
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Eliminar', role: 'destructive', handler: async () => {
          try { await this.admin.deleteRuta(ruta.id); await this.logAction('Eliminar ruta', ruta.nombre, 'ruta', ruta.id); await this.loadData(); this.showToast('Ruta eliminada'); }
          catch { this.showToast('Error', 'danger'); }
        }},
      ],
    });
    await alert.present();
  }

  // ---- BUSES ----
  async deleteBus(bus: Bus) {
    const alert = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: 'Eliminar bus', message: `¿Eliminar ${bus.placa}?`,
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Eliminar', role: 'destructive', handler: async () => {
          try { await this.admin.deleteBus(bus.id); await this.logAction('Eliminar bus', bus.placa, 'bus', bus.id); await this.loadData(); this.showToast('Bus eliminado'); }
          catch { this.showToast('Error', 'danger'); }
        }},
      ],
    });
    await alert.present();
  }

  getBusStatusLabel(estado: string): string {
    return { activo: 'Activo', inactivo: 'Inactivo', en_ruta: 'En ruta', mantenimiento: 'Mant.' }[estado] || estado;
  }

  getBusStatusColor(estado: string): string {
    return { activo: '#00c853', inactivo: '#9aa5b4', en_ruta: '#2196f3', mantenimiento: '#ff9800' }[estado] || '#9aa5b4';
  }

  // ---- USUARIOS ----
  onUserSearch(event: any) {
    this.userSearch = (event.detail.value || '').toLowerCase();
    this.applyUserFilter();
  }

  filterByRole(role: string) {
    this.userRoleFilter = role;
    this.applyUserFilter();
  }

  private applyUserFilter() {
    let list = this.users;
    if (this.userRoleFilter !== 'todos') {
      list = list.filter(u => u.rol === this.userRoleFilter);
    }
    if (this.userSearch) {
      list = list.filter(u =>
        u.nombre_completo.toLowerCase().includes(this.userSearch) ||
        u.correo.toLowerCase().includes(this.userSearch)
      );
    }
    this.filteredUsers = list;
  }

  async changeUserRole(user: UserProfile) {
    const inputs = [
      { type: 'radio' as const, label: 'Pasajero', value: 'pasajero', checked: user.rol === 'pasajero' },
      { type: 'radio' as const, label: 'Chofer', value: 'chofer', checked: user.rol === 'chofer' },
      { type: 'radio' as const, label: 'Admin Empresa', value: 'admin_empresa', checked: user.rol === 'admin_empresa' },
      { type: 'radio' as const, label: 'Admin JIRB', value: 'admin_jirb', checked: user.rol === 'admin_jirb' },
    ];

    const alert = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: `Rol de ${user.nombre_completo}`,
      inputs,
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Guardar', handler: async (rol) => {
          if (rol === 'chofer' || rol === 'admin_empresa') {
            this.assignUserToEmpresa(user.id, rol);
          } else {
            await this.admin.updateUserRole(user.id, rol, null);
            await this.loadData(); this.showToast('Rol actualizado');
          }
        }},
      ],
    });
    await alert.present();
  }

  private async assignUserToEmpresa(userId: string, rol: string) {
    const inputs = this.empresas.map(e => ({
      type: 'radio' as const, label: e.nombre, value: e.id,
    }));

    const alert = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: 'Asignar a empresa',
      inputs,
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Asignar', handler: async (empresaId) => {
          if (!empresaId) return false;
          await this.admin.updateUserRole(userId, rol, empresaId);
          await this.logAction('Cambiar rol', `${rol} en empresa`, 'usuario', userId);
          await this.loadData(); this.showToast('Usuario asignado');
          return true;
        }},
      ],
    });
    await alert.present();
  }

  async toggleUserStatus(user: UserProfile) {
    const newStatus = user.estado === 'activo' ? 'suspendido' : 'activo';
    await this.admin.updateUserStatus(user.id, newStatus);
    await this.loadData();
    this.showToast(`Usuario ${newStatus === 'activo' ? 'activado' : 'suspendido'}`);
  }

  getRoleLabel(rol: string): string {
    return { pasajero: 'Pasajero', chofer: 'Chofer', admin_empresa: 'Admin Empresa', admin_jirb: 'Admin JIRB' }[rol] || rol;
  }

  getRoleColor(rol: string): string {
    return { pasajero: '#00c853', chofer: '#2196f3', admin_empresa: '#9c27b0', admin_jirb: '#ff5722' }[rol] || '#9aa5b4';
  }

  // ---- ALERTAS GPS ----
  async dismissAnomalia(loc: BusLocation) {
    try {
      await this.admin.dismissAnomaly(loc.id);
      this.anomalias = this.anomalias.filter(a => a.id !== loc.id);
      this.showToast('Alerta descartada');
    } catch { this.showToast('Error', 'danger'); }
  }

  // ---- CALIFICACIONES ----
  async deleteCalificacion(cal: Calificacion) {
    await this.admin.deleteCalificacion(cal.id);
    await this.loadData();
    this.showToast('Calificación eliminada');
  }

  getStars(n: number): number[] {
    return Array.from({ length: 5 }, (_, i) => i < n ? 1 : 0);
  }

  get pendingSolicitudes(): number {
    return this.solicitudes.filter(s => s.estado === 'pendiente').length;
  }

  // La clave temporal sale nueva y aleatoria en cada aprobación (antes era la
  // misma clave fija para todas las empresas). Va visible para que JIRB la
  // pueda copiar y pasársela a la empresa, y se puede cambiar por otra que
  // cumpla la misma regla.
  async approveSolicitud(sol: any) {
    const sugerida = generarClaveTemporal();
    const alert = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: 'Aprobar solicitud',
      message: `Se creará la empresa "${sol.nombre_empresa}" y una cuenta de administrador para ${sol.email}. Esta es su contraseña temporal: copiala antes de aprobar.`,
      inputs: [
        { name: 'password', placeholder: 'Contraseña temporal', type: 'text', value: sugerida,
          attributes: { autocomplete: 'off', spellcheck: false } },
      ],
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Aprobar y crear', handler: async (data) => {
          const clave = (data?.password || '').trim();
          if (!claveValida(clave)) {
            this.showToast(`La contraseña necesita ${REGLA_CLAVE}`, 'danger');
            return false;
          }
          const loading = await this.loadingCtrl.create({ message: 'Creando empresa y cuenta...' });
          await loading.present();
          try {
            // Todo en el servidor y en un solo paso (también deja el registro
            // en el log de actividad): si algo falla no queda nada a medias.
            await this.admin.aprobarSolicitud(sol.id, clave);
            await this.loadData();
            await loading.dismiss();
            await this.mostrarCredenciales(sol.email, clave);
            return true;
          } catch (e: any) {
            this.showToast(e?.message || 'Error al aprobar', 'danger');
          }
          await loading.dismiss();
          return true;
        }},
      ],
    });
    await alert.present();
  }

  // Un aviso que se cierra solo en 2 s no alcanza para anotar una contraseña:
  // queda abierta hasta que JIRB la copie o la cierre.
  private async mostrarCredenciales(email: string, clave: string) {
    const aviso = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: 'Empresa y cuenta creadas',
      message: `Pasale estos datos a la empresa. La contraseña no se vuelve a mostrar. Correo: ${esc(email)} · Contraseña: ${esc(clave)}`,
      buttons: [
        { text: 'Cerrar', role: 'cancel' },
        { text: 'Copiar contraseña', handler: () => {
          navigator.clipboard?.writeText(clave)
            .then(() => this.showToast('Contraseña copiada'))
            .catch(() => this.showToast('No se pudo copiar: anotala a mano', 'warning'));
          return false;
        }},
      ],
    });
    await aviso.present();
  }

  // Antes rechazaba al primer toque, sin confirmar ni decir por qué.
  async rejectSolicitud(sol: any) {
    const alert = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: 'Rechazar solicitud',
      message: `¿Rechazar la solicitud de "${esc(sol.nombre_empresa)}"? Podés anotar el motivo (opcional).`,
      inputs: [{ name: 'motivo', type: 'textarea', placeholder: 'Ej.: falta la cédula jurídica' }],
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Rechazar', role: 'destructive', handler: async (d) => {
          try {
            await this.admin.rechazarSolicitud(sol.id, (d?.motivo || '').trim() || null);
            await this.loadData();
            this.showToast('Solicitud rechazada');
          } catch (e: any) {
            this.showToast(e?.message || 'No se pudo rechazar', 'danger');
          }
          return true;
        }},
      ],
    });
    await alert.present();
  }

  // ---- REPORTES DE BUGS ----
  // Emergencias (botón de pánico) separadas del resto: se perdían entre
  // "Atraso"/"Bus averiado" de TODAS las empresas -- mismo problema que ya
  // se resolvió en el panel de empresa, acá a nivel de toda la plataforma.
  get emergenciasJirb(): ReporteBug[] {
    return this.reportes.filter(r => r.titulo === 'Emergencia');
  }

  get reportesNoEmergencia(): ReporteBug[] {
    return this.reportes.filter(r => r.titulo !== 'Emergencia');
  }

  get pendingEmergenciasJirb(): number {
    return this.emergenciasJirb.filter(r => r.estado === 'pendiente').length;
  }

  get pendingReportes(): number {
    return this.reportesNoEmergencia.filter(r => r.estado === 'pendiente').length;
  }

  getUbicacionUrl(r: ReporteBug): string | null {
    return r.descripcion.match(/https:\/\/maps\.google\.com\/\?q=[\d.,-]+/)?.[0] || null;
  }

  // ---- FACTURAS ----
  descargarFacturaJirb(f: Factura) {
    descargarFacturaPDF(f);
  }

  async responderReporte(r: ReporteBug) {
    const modal = await this.modalCtrl.create({ component: ResponderReporteComponent, componentProps: { reporte: r } });
    await modal.present();
    const { data, role } = await modal.onDidDismiss();
    if (role !== 'confirm' || !data) return;

    try {
      await this.admin.responderReporte(r.id, data.estado, data.respuesta, this.profile!.id);
      await this.logAction('Responder reporte', r.titulo, 'reporte_bug', r.id);
      await this.loadData();
      this.showToast('Respuesta guardada');
    } catch (e: any) { this.showToast(e?.message || 'Error', 'danger'); }
  }

  getReporteEstadoLabel(e: string) { return { pendiente: 'Pendiente', en_revision: 'En revisión', resuelto: 'Resuelto' }[e] || e; }
  getReporteEstadoColor(e: string) { return { pendiente: '#ff9800', en_revision: '#2196f3', resuelto: '#00c853' }[e] || '#9aa5b4'; }

  // ---- AVISOS DEL SISTEMA ----
  async addAviso() {
    const modal = await this.modalCtrl.create({ component: AvisoFormComponent });
    await modal.present();
    const { data, role } = await modal.onDidDismiss();
    if (role !== 'confirm' || !data) return;

    try {
      await this.admin.createAviso(this.profile!.id, data.titulo, data.mensaje, data.tipo);
      await this.logAction('Crear aviso', data.titulo, 'aviso_sistema');
      await this.loadData();
      this.showToast('Aviso publicado');
    } catch (e: any) { this.showToast(e?.message || 'Error', 'danger'); }
  }

  async toggleAviso(a: AvisoSistema) {
    try {
      await this.admin.toggleAviso(a.id, !a.activo);
      await this.loadData();
      this.showToast(a.activo ? 'Aviso desactivado' : 'Aviso activado');
    } catch (e: any) { this.showToast(e?.message || 'Error', 'danger'); }
  }

  async deleteAviso(a: AvisoSistema) {
    const alert = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: 'Eliminar aviso', message: `¿Eliminar "${a.titulo}"?`,
      buttons: [{ text: 'Cancelar', role: 'cancel' }, { text: 'Eliminar', role: 'destructive', handler: async () => {
        await this.admin.deleteAviso(a.id); await this.loadData(); this.showToast('Aviso eliminado');
      }}],
    });
    await alert.present();
  }

  getAvisoColor(t: string) { return { info: '#2196f3', advertencia: '#ff9800', urgente: '#f44336' }[t] || '#2196f3'; }
  getAvisoIcon(t: string) { return { info: 'information-circle-outline', advertencia: 'warning-outline', urgente: 'alert-circle-outline' }[t] || 'information-circle-outline'; }

  // ---- PUBLICIDAD ----
  async addAnuncio() {
    const modal = await this.modalCtrl.create({ component: AnuncioFormComponent });
    await modal.present();
    const { data, role } = await modal.onDidDismiss();
    if (role !== 'confirm' || !data) return;

    try {
      await this.admin.createAnuncio({ ...data, autor_id: this.profile!.id });
      await this.logAction('Crear anuncio', data.titulo, 'anuncio');
      await this.loadData();
      this.showToast('Anuncio publicado');
    } catch (e: any) { this.showToast(e?.message || 'Error', 'danger'); }
  }

  async editAnuncio(a: Anuncio) {
    const modal = await this.modalCtrl.create({ component: AnuncioFormComponent, componentProps: { anuncio: a } });
    await modal.present();
    const { data, role } = await modal.onDidDismiss();
    if (role !== 'confirm' || !data) return;

    try {
      await this.admin.updateAnuncio(a.id, data);
      await this.logAction('Editar anuncio', a.titulo, 'anuncio', a.id);
      await this.loadData();
      this.showToast('Anuncio actualizado');
    } catch (e: any) { this.showToast(e?.message || 'Error', 'danger'); }
  }

  async toggleAnuncio(a: Anuncio) {
    try {
      await this.admin.updateAnuncio(a.id, { activo: !a.activo });
      await this.loadData();
      this.showToast(a.activo ? 'Anuncio desactivado' : 'Anuncio activado');
    } catch (e: any) { this.showToast(e?.message || 'Error', 'danger'); }
  }

  async deleteAnuncio(a: Anuncio) {
    const alert = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: 'Eliminar anuncio', message: `¿Eliminar "${a.titulo}"? Esto no borra el archivo subido, solo el anuncio.`,
      buttons: [{ text: 'Cancelar', role: 'cancel' }, { text: 'Eliminar', role: 'destructive', handler: async () => {
        await this.admin.deleteAnuncio(a.id); await this.loadData(); this.showToast('Anuncio eliminado');
      }}],
    });
    await alert.present();
  }

  getEspacioLabel(e: string) { return { apertura: 'Apertura (splash)', lista: 'Lista de rutas' }[e] || e; }
  isAnuncioVigente(a: Anuncio): boolean {
    const now = Date.now();
    const inicio = new Date(a.fecha_inicio).getTime();
    const fin = a.fecha_fin ? new Date(a.fecha_fin).getTime() : Infinity;
    return a.activo && now >= inicio && now <= fin;
  }

  getEmpresaPlan(empresaId: string): string {
    const sub = this.suscripcionMap.get(empresaId);
    return (sub?.plan as any)?.nombre || 'Sin plan';
  }

  getEmpresaPlanColor(empresaId: string): string {
    const name = this.getEmpresaPlan(empresaId);
    if (name === 'Enterprise') return '#ff5722';
    if (name === 'Pro') return '#9c27b0';
    if (name === 'Básico') return '#2196f3';
    return '#b0b8c4';
  }

  async changePlan(empresa: Empresa) {
    const inputs = this.planes.map(p => ({
      type: 'radio' as const,
      label: `${p.nombre} (${p.max_buses} buses, ${p.max_rutas === 9999 ? '∞' : p.max_rutas} rutas)`,
      value: p.id,
      checked: this.getEmpresaPlan(empresa.id) === p.nombre,
    }));

    const alert = await this.alertCtrl.create({ cssClass: 'buxi-alert',
      header: `Plan de ${empresa.nombre}`,
      inputs,
      buttons: [
        { text: 'Cancelar', role: 'cancel' },
        { text: 'Asignar', handler: async (planId) => {
          if (!planId) return false;
          await this.admin.assignPlan(empresa.id, planId);
          // Si la empresa había solicitado un cambio, esto la resuelve
          // aunque JIRB haya asignado un plan distinto al pedido.
          await this.admin.resolverSolicitudesDeEmpresa(empresa.id);
          // El comprobante se emite acá porque "vendido" literalmente
          // significa esto: no hay pasarela de pago, JIRB confirmando
          // el plan ES el momento de la venta.
          const plan = this.planes.find(p => p.id === planId);
          if (plan) {
            try { await this.admin.crearFactura(empresa.id, planId, plan.precio_mensual); } catch {}
          }
          await this.logAction('Cambiar plan', `${empresa.nombre}`, 'empresa', empresa.id);
          await this.loadData();
          this.showToast('Plan actualizado');
          return true;
        }},
      ],
    });
    await alert.present();
  }

  async updatePlanPrice(plan: Plan, newPrice: string) {
    const price = parseFloat(newPrice);
    if (isNaN(price)) return;
    await this.admin.updatePlan(plan.id, { precio_mensual: price });
    plan.precio_mensual = price;
    this.showToast('Precio actualizado');
  }

  getTabTitle(): string {
    const titles: Record<string, string> = {
      overview: 'Resumen de la plataforma', mapa: 'Mapa en vivo',
      empresas: 'Gestión de empresas', rutas: 'Gestión de rutas',
      buses: 'Gestión de buses', usuarios: 'Gestión de usuarios',
      viajes: 'Historial de viajes', calificaciones: 'Reseñas y calificaciones',
      alertas: 'Alertas de GPS sospechoso', reportes: 'Reportes de empresas',
      solicitudes: 'Solicitudes de empresas', avisos: 'Avisos del sistema',
      publicidad: 'Publicidad', logs: 'Registro de actividad', planes: 'Planes y suscripciones',
      config: 'Configuración del sistema', paradas: 'Paradas municipales y terminales',
    };
    return titles[this.activeTab] || '';
  }

  async updateConfigValue(item: SystemConfig, newValue: string) {
    try {
      await this.admin.updateConfig(item.key, newValue);
      item.value = newValue;
      this.showToast('Configuración actualizada');
    } catch { this.showToast('Error', 'danger'); }
  }

  getConfigLabel(key: string): string {
    const labels: Record<string, string> = {
      gps_refresh_seconds: 'Refresco GPS (segundos)',
      max_speed_kmh: 'Velocidad máxima (km/h)',
      operating_hours_start: 'Hora inicio operaciones',
      operating_hours_end: 'Hora fin operaciones',
      eta_enabled: 'ETA habilitado',
      maintenance_alert_km: 'Alerta mantenimiento (km)',
    };
    return labels[key] || key;
  }

  async onLogout() {
    await this.supabase.signOut();
    this.router.navigate(['/auth/login'], { replaceUrl: true });
  }

  async refreshData() {
    const loading = await this.loadingCtrl.create({ message: 'Actualizando...' });
    await loading.present();
    await this.loadData();
    await loading.dismiss();
  }

  private async logAction(accion: string, detalle?: string, entidad?: string, entidadId?: string) {
    try {
      await this.admin.addLog(this.profile?.id || null, accion, detalle, entidad, entidadId);
    } catch (e) {
      // Un log de auditoría con huecos invisibles vale menos que no tenerlo. La
      // acción ya se ejecutó, así que lo único honesto es decir que no quedó
      // registrada en vez de dejar el rastro incompleto y callado.
      logError('JIRB: no se pudo registrar "' + accion + '" en el log de auditoría', e);
      await this.showToast('La acción se hizo, pero no quedó registrada en el log', 'warning');
    }
  }

  private async showToast(msg: string, color = 'success') {
    const t = await this.toastCtrl.create({ message: msg, duration: 2000, color, position: 'top' });
    await t.present();
  }
}
