/* Buxci · la ruta Liberia – La Cruz como maqueta en 3D.

   Fuente del módulo que se empaqueta en ../ruta3d.min.js con esbuild
   (`npm run portada:3d`). Lleva solo lo que usa de three.js.

   Qué es real y qué no:
   - el trazado de la ruta es el guardado en Buxci (datos/ruta-liberia-la-cruz.json);
   - el bus es el modelo propio de la marca (diseno/bus_buxi.blend, exportado a
     datos/bus-buxci.json), agrandado ~200 veces para que se vea a escala de mapa;
   - las curvas de nivel del suelo son decorativas: no son el relieve real.

   La simulación (dónde va el bus) la lleva demo.js; acá solo se dibuja. */
import {
  WebGLRenderer, Scene, PerspectiveCamera, Color, Fog, HemisphereLight, DirectionalLight,
  PlaneGeometry, MeshStandardMaterial, MeshBasicMaterial, Mesh, Group, BufferGeometry,
  BufferAttribute, CatmullRomCurve3, Vector3, TubeGeometry, CanvasTexture, CylinderGeometry,
  RingGeometry, PCFShadowMap, LinearSRGBColorSpace, AdditiveBlending, SRGBColorSpace, RepeatWrapping, MathUtils
} from 'three';

const FONDO = 0x0b111b;
const VERDE = 0x00e06a;
const LARGO_BUS = 2.4; // unidades de escena (1 unidad = 1 km)

/* ------------------------------------------------------------ proyección */
function proyector(trazado) {
  const lng0 = trazado.reduce((s, p) => s + p[0], 0) / trazado.length;
  const lat0 = trazado.reduce((s, p) => s + p[1], 0) / trazado.length;
  const kx = 111.32 * Math.cos(lat0 * Math.PI / 180), kz = 110.57;
  // Norte hacia -z: el mapa se lee como un plano visto desde el sur.
  return (p, y = 0) => new Vector3((p[0] - lng0) * kx, y, -(p[1] - lat0) * kz);
}

/* ----------------------------------- el suelo: curvas de nivel en una textura */
function texturaSuelo() {
  const n = 1024, cv = document.createElement('canvas');
  cv.width = cv.height = n;
  const cx = cv.getContext('2d');
  cx.fillStyle = '#0f1825';
  cx.fillRect(0, 0, n, n);
  // Retícula cada 64 px: el papel cuadriculado de una carta de ruta.
  cx.strokeStyle = 'rgba(255,255,255,0.045)';
  cx.lineWidth = 1;
  cx.beginPath();
  for (let i = 0; i <= n; i += 64) { cx.moveTo(i + 0.5, 0); cx.lineTo(i + 0.5, n); cx.moveTo(0, i + 0.5); cx.lineTo(n, i + 0.5); }
  cx.stroke();
  // Curvas de nivel (cuadrados marchantes sobre un campo de ondas).
  const c = 96, paso = n / c, v = new Float32Array((c + 1) * (c + 1));
  for (let j = 0; j <= c; j++) for (let i = 0; i <= c; i++) {
    const x = i / c * 9, y = j / c * 9;
    v[j * (c + 1) + i] = (Math.sin(x * 0.9) * 0.5 + Math.sin(y * 1.1 + 1.3) * 0.42 +
      Math.sin(x * 0.7 + y * 0.6) * 0.33 + Math.cos(x * 0.5 - y * 1.2) * 0.22) * 2.2 + 3;
  }
  cx.strokeStyle = 'rgba(160, 200, 230, 0.14)';
  cx.beginPath();
  for (let lvl = 0.5; lvl < 7; lvl += 1) {
    for (let j = 0; j < c; j++) for (let i = 0; i < c; i++) {
      const a = v[j * (c + 1) + i], b = v[j * (c + 1) + i + 1], cc = v[(j + 1) * (c + 1) + i + 1], d = v[(j + 1) * (c + 1) + i];
      const k = (a > lvl ? 8 : 0) | (b > lvl ? 4 : 0) | (cc > lvl ? 2 : 0) | (d > lvl ? 1 : 0);
      if (k === 0 || k === 15) continue;
      const x0 = i * paso, y0 = j * paso, x1 = x0 + paso, y1 = y0 + paso;
      const arX = x0 + paso * (lvl - a) / (b - a), deY = y0 + paso * (lvl - b) / (cc - b);
      const abX = x0 + paso * (lvl - d) / (cc - d), izY = y0 + paso * (lvl - a) / (d - a);
      const s = (p, q, r, t) => { cx.moveTo(p, q); cx.lineTo(r, t); };
      switch (k) {
        case 1: case 14: s(x0, izY, abX, y1); break;
        case 2: case 13: s(abX, y1, x1, deY); break;
        case 3: case 12: s(x0, izY, x1, deY); break;
        case 4: case 11: s(arX, y0, x1, deY); break;
        case 6: case 9: s(arX, y0, abX, y1); break;
        case 7: case 8: s(x0, izY, arX, y0); break;
        case 5: s(x0, izY, arX, y0); s(abX, y1, x1, deY); break;
        case 10: s(x0, izY, abX, y1); s(arX, y0, x1, deY); break;
      }
    }
  }
  cx.stroke();
  const t = new CanvasTexture(cv);
  t.colorSpace = SRGBColorSpace;
  t.wrapS = t.wrapT = RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/* ------------------------------------------------------------------- bus */
function armarBus(datos) {
  const g = new Group();
  const centros = {};
  for (const [nombre, pz] of Object.entries(datos.piezas)) {
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(Float32Array.from(pz.p, (x) => x / 1000), 3));
    geo.setAttribute('normal', new BufferAttribute(Float32Array.from(pz.n, (x) => x / 100), 3));
    geo.setIndex(pz.i);
    geo.computeBoundingBox();
    const col = new Color().setRGB(pz.color[0], pz.color[1], pz.color[2], LinearSRGBColorSpace);
    const mat = new MeshStandardMaterial({ color: col, roughness: 0.55, metalness: 0.05 });
    if (nombre === 'Buxi_Verde') { mat.roughness = 0.35; mat.metalness = 0.15; }
    if (nombre === 'Vidrio') { mat.roughness = 0.12; mat.metalness = 0.6; }
    if (nombre === 'Rin') { mat.metalness = 0.8; mat.roughness = 0.3; }
    if (nombre === 'Faro') { mat.emissive = new Color(0xfff2d6); mat.emissiveIntensity = 2.2; }
    if (nombre === 'Stop') { mat.emissive = new Color(0xff2a2a); mat.emissiveIntensity = 1.6; }
    const m = new Mesh(geo, mat);
    m.castShadow = true;
    g.add(m);
    const bb = geo.boundingBox;
    centros[nombre] = (bb.min.z + bb.max.z) / 2;
  }
  // Centrar, apoyar las ruedas en el suelo y dejar el frente (los faros) hacia +z.
  const caja = { min: new Vector3(Infinity, Infinity, Infinity), max: new Vector3(-Infinity, -Infinity, -Infinity) };
  g.children.forEach((m) => { caja.min.min(m.geometry.boundingBox.min); caja.max.max(m.geometry.boundingBox.max); });
  const largo = caja.max.z - caja.min.z;
  const interior = new Group();
  interior.add(...g.children);
  interior.position.set(-(caja.min.x + caja.max.x) / 2, -caja.min.y, -(caja.min.z + caja.max.z) / 2);
  const bus = new Group();
  const giro = new Group();
  giro.add(interior);
  if ((centros.Faro ?? 0) < (caja.min.z + caja.max.z) / 2) giro.rotation.y = Math.PI;
  bus.add(giro);
  bus.scale.setScalar(LARGO_BUS / largo);
  return bus;
}

/* ---------------------------------------------------------- la escena */
export async function crearEscena(contenedor, opciones) {
  const { trazado, paradas = [], urlBus, quieto = false } = opciones;
  const lienzo = document.createElement('canvas');
  lienzo.className = 'ruta3d';
  lienzo.setAttribute('aria-hidden', 'true');
  const render = new WebGLRenderer({ canvas: lienzo, antialias: true, powerPreference: 'high-performance' });
  if (!render.getContext()) throw new Error('sin WebGL');
  render.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  render.shadowMap.enabled = true;
  render.shadowMap.type = PCFShadowMap;
  contenedor.appendChild(lienzo);

  const escena = new Scene();
  escena.background = new Color(FONDO);
  escena.fog = new Fog(FONDO, 34, 95);
  const camara = new PerspectiveCamera(38, 1, 0.1, 400);

  escena.add(new HemisphereLight(0xd6ecff, 0x0b111b, 1.1));
  const sol = new DirectionalLight(0xffffff, 2.4);
  sol.castShadow = true;
  sol.shadow.mapSize.set(1024, 1024);
  Object.assign(sol.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 1, far: 60 });
  sol.shadow.bias = -0.0005;
  escena.add(sol, sol.target);

  const proyectar = proyector(trazado);
  const puntos = trazado.map((p) => proyectar(p, 0.06));
  // Centro y tamaño por el rectángulo que ocupa la ruta (el promedio de los
  // puntos se corre hacia las curvas, donde hay más puntos).
  const minP = puntos.reduce((m, p) => m.min(p), puntos[0].clone());
  const maxP = puntos.reduce((m, p) => m.max(p), puntos[0].clone());
  const centro = minP.clone().add(maxP).multiplyScalar(0.5);
  const extension = Math.max(maxP.x - minP.x, maxP.z - minP.z);

  // Suelo
  const tex = texturaSuelo();
  tex.repeat.set(3, 3);
  const suelo = new Mesh(new PlaneGeometry(240, 240), new MeshStandardMaterial({ map: tex, roughness: 0.95, metalness: 0 }));
  suelo.rotation.x = -Math.PI / 2;
  suelo.position.set(centro.x, 0, centro.z);
  suelo.receiveShadow = true;
  escena.add(suelo);

  // La ruta: un tubo apagado entero y, encima, el tramo recorrido encendido.
  const curva = new CatmullRomCurve3(puntos, false, 'centripetal');
  const SEG = 900, RAD = 6;
  // El tramo encendido es un poco más grueso que el apagado: si fueran
  // iguales se pisan y el borde sale serruchado.
  escena.add(new Mesh(new TubeGeometry(curva, SEG, 0.14, RAD, false), new MeshStandardMaterial({ color: 0x2b7a55, roughness: 0.6 })));
  const hecho = new Mesh(new TubeGeometry(curva, SEG, 0.18, RAD, false), new MeshBasicMaterial({ color: VERDE }));
  escena.add(hecho);
  const porSegmento = RAD * 6; // índices por tramo del tubo

  // Marcas cada 10 km: puntos chicos sobre el trazado.
  const largoCurva = curva.getLength();
  const marca = new CylinderGeometry(0.09, 0.09, 0.05, 12);
  const matMarca = new MeshBasicMaterial({ color: 0xc9d6e6 });
  for (let k = 10; k < largoCurva; k += 10) {
    const m = new Mesh(marca, matMarca);
    m.position.copy(curva.getPointAt(k / largoCurva)).setY(0.2);
    escena.add(m);
  }

  // Terminales: un poste y un anillo en el piso, con su nombre en HTML.
  const etiquetas = [];
  for (const par of paradas) {
    const p = proyectar(par.lngLat);
    const poste = new Mesh(new CylinderGeometry(0.06, 0.06, 1.2, 12), new MeshBasicMaterial({ color: 0xffffff }));
    poste.position.set(p.x, 0.6, p.z);
    const anillo = new Mesh(new RingGeometry(0.34, 0.44, 40), new MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }));
    anillo.rotation.x = -Math.PI / 2;
    anillo.position.set(p.x, 0.03, p.z);
    escena.add(poste, anillo);
    const el = document.createElement('span');
    el.className = 'ruta3d__etiqueta';
    el.textContent = par.nombre;
    contenedor.appendChild(el);
    etiquetas.push({ el, pos: new Vector3(p.x, 1.5, p.z) });
  }

  // El bus
  const datosBus = await fetch(urlBus).then((r) => { if (!r.ok) throw new Error('bus ' + r.status); return r.json(); });
  const bus = armarBus(datosBus);
  escena.add(bus);

  // Dónde está el bus, aun desde lejos: un aro que late en el piso y un haz
  // de luz vertical, como el punto en vivo de la app.
  const baliza = new Group();
  const aro = new Mesh(new RingGeometry(1.0, 1.14, 48), new MeshBasicMaterial({ color: VERDE, transparent: true, opacity: 0.8, depthWrite: false }));
  aro.rotation.x = -Math.PI / 2;
  aro.position.y = 0.04;
  const haz = new Mesh(new CylinderGeometry(0.05, 0.05, 1, 10, 1, true), new MeshBasicMaterial({ color: VERDE, transparent: true, opacity: 0.45, blending: AdditiveBlending, depthWrite: false }));
  baliza.add(aro, haz);
  escena.add(baliza);
  let escalaBaliza = 1;

  /* --------------------------------------------------------- cámara
     Va detrás del bus, a la altura de un dron. Arrastrar la gira alrededor;
     al soltar, vuelve sola detrás del bus. «Ver toda la ruta» la aleja. */
  const estado = {
    rumbo: 0, giroUsuario: 0, alturaUsuario: 0, soltadoEn: 0,
    vista: 'bus', // 'bus' | 'ruta'
    objetivo: new Vector3().copy(puntos[0]), cam: new Vector3(), primera: true
  };
  let arrastrando = null;
  lienzo.addEventListener('pointerdown', (e) => {
    arrastrando = { x: e.clientX, y: e.clientY, giro: estado.giroUsuario, alt: estado.alturaUsuario, id: e.pointerId };
    lienzo.setPointerCapture(e.pointerId);
    contenedor.classList.add('arrastrando');
  });
  lienzo.addEventListener('pointermove', (e) => {
    if (!arrastrando || e.pointerId !== arrastrando.id) return;
    estado.giroUsuario = arrastrando.giro - (e.clientX - arrastrando.x) * 0.008;
    estado.alturaUsuario = MathUtils.clamp(arrastrando.alt + (e.clientY - arrastrando.y) * 0.004, -0.35, 0.6);
  });
  const soltar = () => { if (!arrastrando) return; arrastrando = null; estado.soltadoEn = performance.now(); contenedor.classList.remove('arrastrando'); };
  lienzo.addEventListener('pointerup', soltar);
  lienzo.addEventListener('pointercancel', soltar);

  /* --------------------------------------------------------- tamaño */
  function medir() {
    const w = contenedor.clientWidth || 1, h = contenedor.clientHeight || 1;
    render.setSize(w, h, false);
    camara.aspect = w / h;
    camara.updateProjectionMatrix();
  }
  medir();
  new ResizeObserver(medir).observe(contenedor);

  /* ---------------------------------------------------------- dibujo */
  const tmp = new Vector3();
  let visible = true, ultimo = 0, pedido = 0, apagada = false;
  function cuadro(t) {
    pedido = 0;
    if (!visible) return;
    const dt = Math.min(0.05, ultimo ? (t - ultimo) / 1000 : 0.016);
    ultimo = t;
    const suave = 1 - Math.exp(-dt * 3.2);

    // Al soltar, el giro vuelve despacio a cero (detrás del bus).
    if (!arrastrando && !quieto && t - estado.soltadoEn > 2200) {
      estado.giroUsuario *= 1 - Math.min(1, dt * 0.9);
      estado.alturaUsuario *= 1 - Math.min(1, dt * 0.9);
    }
    // La niebla se corre con la vista: cerca del bus da profundidad; desde
    // arriba no tiene que tapar la otra punta de la ruta.
    const lejos = estado.vista === 'ruta';
    escena.fog.near += ((lejos ? 140 : 34) - escena.fog.near) * suave;
    escena.fog.far += ((lejos ? 260 : 95) - escena.fog.far) * suave;
    let dist, elev, azi;
    if (estado.vista === 'ruta') {
      estado.objetivo.lerp(centro, suave);
      // Más alto y más lejos: la ruta entera (unos 60 km de norte a sur) en cuadro.
      dist = extension * 1.75; elev = MathUtils.clamp(1.22 + estado.alturaUsuario, 0.6, 1.45); azi = 0.3 + estado.giroUsuario;
    } else {
      estado.objetivo.lerp(bus.position, estado.primera ? 1 : suave);
      dist = 9.5; elev = 0.42 + estado.alturaUsuario; azi = estado.rumbo + Math.PI + 0.55 + estado.giroUsuario;
    }
    tmp.set(Math.sin(azi) * Math.cos(elev) * dist, Math.sin(elev) * dist + 0.4, Math.cos(azi) * Math.cos(elev) * dist).add(estado.objetivo);
    if (estado.primera) { estado.cam.copy(tmp); estado.primera = false; } else estado.cam.lerp(tmp, suave);
    camara.position.copy(estado.cam);
    camara.lookAt(estado.objetivo.x, estado.objetivo.y + 0.3, estado.objetivo.z);

    // La baliza crece con la distancia para que se vea igual de cerca y de lejos.
    escalaBaliza += ((estado.vista === 'ruta' ? 3.2 : 1) - escalaBaliza) * suave;
    baliza.position.copy(bus.position);
    const latido = quieto ? 0.5 : (t / 1600) % 1;
    aro.scale.setScalar(escalaBaliza * (0.8 + latido * 0.9));
    aro.material.opacity = 0.85 * (1 - latido);
    const altoHaz = estado.vista === 'ruta' ? 9 : 3.2;
    haz.scale.set(escalaBaliza * 0.8, altoHaz, escalaBaliza * 0.8);
    haz.position.y = altoHaz / 2;

    sol.position.set(bus.position.x + 8, 18, bus.position.z + 6);
    sol.target.position.copy(bus.position);

    render.render(escena, camara);

    // Nombres de las terminales sobre su poste.
    const w = contenedor.clientWidth, h = contenedor.clientHeight;
    for (const e of etiquetas) {
      tmp.copy(e.pos).project(camara);
      const dentro = tmp.z < 1 && Math.abs(tmp.x) < 1.1 && Math.abs(tmp.y) < 1.1;
      e.el.style.opacity = dentro ? '1' : '0';
      e.el.style.transform = `translate(${((tmp.x + 1) / 2 * w).toFixed(1)}px, ${((1 - tmp.y) / 2 * h).toFixed(1)}px) translate(-50%, -100%)`;
    }
    pedido = requestAnimationFrame(cuadro);
  }
  function arrancar() { if (!pedido && visible && !apagada) { ultimo = 0; pedido = requestAnimationFrame(cuadro); } }
  const vigia = new IntersectionObserver((en) => { visible = en[0].isIntersecting; arrancar(); }, { threshold: 0.01 });
  vigia.observe(contenedor);
  const alCambiarPestana = () => { visible = !document.hidden; arrancar(); };
  document.addEventListener('visibilitychange', alCambiarPestana);
  arrancar();

  /* -------------------------------------------------------- lo público */
  return {
    /** Ubica el bus a una fracción (0–1) del recorrido. */
    mover(f) {
      const u = MathUtils.clamp(f, 0, 1);
      curva.getPointAt(u, bus.position).setY(0);
      const tg = curva.getTangentAt(Math.min(0.9999, Math.max(0.0001, u)));
      const rumbo = Math.atan2(tg.x, tg.z);
      // El rumbo cambia suave: en las curvas cerradas no da latigazos.
      let d = rumbo - bus.rotation.y;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      bus.rotation.y += d * 0.25;
      estado.rumbo = bus.rotation.y;
      const n = Math.floor(SEG * u) * porSegmento;
      hecho.geometry.setDrawRange(0, Math.max(0, n));
    },
    verRuta(si) { estado.vista = si ? 'ruta' : 'bus'; estado.giroUsuario = 0; estado.alturaUsuario = 0; },
    /** Apaga la escena y devuelve la memoria de la tarjeta gráfica (la app
        la usa en el login, que se monta y se desmonta al navegar). */
    destruir() {
      apagada = true;
      visible = false;
      cancelAnimationFrame(pedido);
      vigia.disconnect();
      document.removeEventListener('visibilitychange', alCambiarPestana);
      escena.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) [].concat(o.material).forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); });
      });
      render.dispose();
      render.forceContextLoss();
      lienzo.remove();
      etiquetas.forEach((e) => e.el.remove());
    },
    largoKm: largoCurva
  };
}
