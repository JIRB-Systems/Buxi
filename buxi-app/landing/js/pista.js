/* Buxci · portada — el lenguaje "pista": curvas de nivel, la costura de
   cuadros entre lo claro y lo oscuro, y la portada que retrocede cuando la
   sección siguiente la tapa. Sin librerías. */
(function () {
  'use strict';

  var quieto = window.matchMedia('(prefers-reduced-motion: reduce)');

  function tamanoCanvas(cv, maxDpr) {
    var r = cv.getBoundingClientRect();
    var dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    var w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    var cx = cv.getContext('2d');
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { cx: cx, w: w, h: h };
  }

  // Corre `cada` mientras el elemento esté a la vista, como mucho cada `ms`.
  function mientrasSeVea(el, ms, cada) {
    var visible = false, ultimo = 0, pedido = 0;
    function cuadro(t) {
      pedido = 0;
      if (!visible) return;
      if (t - ultimo >= ms) { ultimo = t; cada(t); }
      pedido = requestAnimationFrame(cuadro);
    }
    new IntersectionObserver(function (en) {
      visible = en[0].isIntersecting;
      if (visible && !pedido) pedido = requestAnimationFrame(cuadro);
    }).observe(el);
  }

  /* ------------------------------------------------------ curvas de nivel
     Un campo suave de ondas y sus líneas de igual altura, por cuadrados
     marchantes: el relieve de una carta topográfica que se mueve despacio. */
  var NIVELES = 3, CELDAS = 48, ESCALA = 3.2;

  // Cada canvas guarda su tamaño y su color: nada de leer el layout ni el
  // estilo en cada cuadro (eso era lo caro en teléfonos).
  function Curvas(cv) {
    this.cv = cv; this.cx = cv.getContext('2d'); this.w = 0; this.h = 0; this.color = '';
    this.v = null; this.cols = 0; this.filas = 0;
  }
  Curvas.prototype.medir = function () {
    var r = this.cv.getBoundingClientRect();
    this.w = Math.max(1, Math.round(r.width)); this.h = Math.max(1, Math.round(r.height));
    // A 1x: son líneas de 1 px casi transparentes, no hace falta más.
    this.cv.width = this.w; this.cv.height = this.h;
    this.color = getComputedStyle(this.cv).color;
    this.cols = this.w >= this.h ? CELDAS : Math.max(8, Math.round(CELDAS * this.w / this.h));
    this.filas = Math.max(8, Math.round(this.cols * this.h / this.w));
    this.v = new Float32Array((this.cols + 1) * (this.filas + 1));
    this.fx = new Float32Array(this.cols + 1); this.fy = new Float32Array(this.filas + 1);
  };
  Curvas.prototype.dibujar = function (t) {
    if (!this.v) this.medir();
    var cx = this.cx, w = this.w, h = this.h, cols = this.cols, filas = this.filas, v = this.v;
    var n = cols + 1, dx = w / cols, dy = h / filas, asp = w / h, i, j;
    // Lo que depende solo de la columna o solo de la fila se calcula una vez.
    for (i = 0; i <= cols; i++) this.fx[i] = ((i / cols) * 2 - 1) * asp * ESCALA;
    for (j = 0; j <= filas; j++) this.fy[j] = ((j / filas) * 2 - 1) * ESCALA;
    for (j = 0; j <= filas; j++) {
      var y = this.fy[j], torceX = Math.sin(y * 0.7 + t * 0.6) * 0.35;
      for (i = 0; i <= cols; i++) {
        var x = this.fx[i];
        var qx = x + torceX, qy = y + Math.cos(x * 0.6 - t * 0.5) * 0.35;
        v[j * n + i] = ((
          Math.sin(qx * 0.9 + t * 0.5) * 0.5 +
          Math.sin(qy * 1.1 - t * 0.38) * 0.42 +
          Math.sin(qx * 0.7 + qy * 0.6 + t * 0.27) * 0.33 +
          Math.cos(qx * 0.5 - qy * 1.2 - t * 0.44) * 0.22
        ) * 0.5 + 0.5) * NIVELES;
      }
    }
    cx.clearRect(0, 0, w, h);
    cx.strokeStyle = this.color;
    cx.lineWidth = 1;
    cx.beginPath();
    for (var lvl = 0.5; lvl < NIVELES; lvl += 1) {
      for (j = 0; j < filas; j++) {
        var y0 = j * dy;
        for (i = 0; i < cols; i++) {
          var a = v[j * n + i], b = v[j * n + i + 1], c = v[(j + 1) * n + i + 1], d = v[(j + 1) * n + i];
          var k = (a > lvl ? 8 : 0) | (b > lvl ? 4 : 0) | (c > lvl ? 2 : 0) | (d > lvl ? 1 : 0);
          if (k === 0 || k === 15) continue;
          var x0 = i * dx;
          // Los cuatro cortes posibles sobre los bordes de la celda.
          var arX = x0 + dx * (lvl - a) / (b - a), deY = y0 + dy * (lvl - b) / (c - b);
          var abX = x0 + dx * (lvl - d) / (c - d), izY = y0 + dy * (lvl - a) / (d - a);
          var x1 = x0 + dx, y1 = y0 + dy;
          switch (k) {
            case 1: case 14: cx.moveTo(x0, izY); cx.lineTo(abX, y1); break;
            case 2: case 13: cx.moveTo(abX, y1); cx.lineTo(x1, deY); break;
            case 3: case 12: cx.moveTo(x0, izY); cx.lineTo(x1, deY); break;
            case 4: case 11: cx.moveTo(arX, y0); cx.lineTo(x1, deY); break;
            case 6: case 9: cx.moveTo(arX, y0); cx.lineTo(abX, y1); break;
            case 7: case 8: cx.moveTo(x0, izY); cx.lineTo(arX, y0); break;
            case 5: cx.moveTo(x0, izY); cx.lineTo(arX, y0); cx.moveTo(abX, y1); cx.lineTo(x1, deY); break;
            case 10: cx.moveTo(x0, izY); cx.lineTo(abX, y1); cx.moveTo(arX, y0); cx.lineTo(x1, deY); break;
          }
        }
      }
    }
    cx.stroke();
  };

  function iniciarCurvas() {
    var lista = document.querySelectorAll('[data-curvas]');
    if (!lista.length) return;
    var inicio = performance.now();
    // Solo se mueven en pantallas grandes con mouse; en teléfonos quedan
    // quietas (un dibujo y listo) para no gastar batería ni trabar el scroll.
    var mueve = window.matchMedia('(min-width: 64rem) and (pointer: fine)');
    lista.forEach(function (cv) {
      var c = new Curvas(cv), t0 = 4;
      function pintar(t) { c.dibujar(quieto.matches || !mueve.matches ? t0 : t0 + (t - inicio) / 1000 * 0.9); }
      new ResizeObserver(function () { c.medir(); pintar(performance.now()); }).observe(cv);
      mientrasSeVea(cv, 66, function (t) { if (!quieto.matches && mueve.matches) pintar(t); });
    });
  }

  /* --------------------------------------------- la costura en cuadros
     El fondo claro de arriba entra en la sección oscura como filas
     sólidas, se parte en un tablero y se deshace al bajar. */
  function ruido(x, y) {
    var h = Math.imul(x | 0, 2654435761) ^ Math.imul(y | 0, 1597334677);
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h = Math.imul(h ^ (h >>> 13), 3266489917);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  }
  function iniciarCuadros() {
    var cv = document.querySelector('[data-cuadros]');
    if (!cv) return;
    var sec = cv.parentElement, pedido = 0, ultimo = -1;
    function pintar() {
      pedido = 0;
      var vh = window.innerHeight || 1;
      var top = sec.getBoundingClientRect().top;
      // 0 con la sección entrando por abajo, 1 con su borde arriba de todo
      var prog = Math.min(1, Math.max(0, 1 - top / vh));
      if (Math.abs(prog - ultimo) < 0.002 && ultimo >= 0) return;
      ultimo = prog;
      var m = tamanoCanvas(cv, 2), cx = m.cx, w = m.w, h = m.h;
      var est = getComputedStyle(cv);
      var claro = est.color, acento = est.getPropertyValue('--cuadro-acento').trim() || '#00e06a';
      var celda = w < 640 ? 16 : 24;
      var cols = Math.ceil(w / celda), filas = Math.ceil(h / celda), sube = prog * 1.15;
      cx.clearRect(0, 0, w, h);
      for (var y = 0; y < filas; y++) {
        var hondo = y / Math.max(1, filas - 1) + sube;
        if (hondo > 1) break;
        var solido = hondo <= 0.14;
        var resto = Math.max(0, 1 - (hondo - 0.14) / 0.86);
        if (!solido && resto <= 0) break;
        for (var x = 0; x < cols; x++) {
          if (!solido) {
            if ((x + y) % 2) continue;
            if (ruido(x, y) > resto) continue;
          }
          cx.fillStyle = !solido && ruido(x + 71, y + 13) < 0.06 ? acento : claro;
          cx.fillRect(x * celda, y * celda, celda, celda);
        }
      }
    }
    function pedir() { if (!pedido) pedido = requestAnimationFrame(pintar); }
    // Arranca recién cuando la sección se acerca: al cargar está fuera de la
    // pantalla y medirla antes obligaría a recalcular toda la página.
    var activo = false;
    new IntersectionObserver(function (en) {
      if (activo || !en[0].isIntersecting) return;
      activo = true;
      window.addEventListener('scroll', pedir, { passive: true });
      new ResizeObserver(function () { ultimo = -1; pedir(); }).observe(cv);
      pedir();
    }, { rootMargin: '0px 0px 25% 0px' }).observe(sec);
  }

  /* -------------------------------------------------- la portada en pila
     Con pantalla grande, la portada queda fija y la sección siguiente le
     pasa por encima; la portada retrocede (se achica y se oscurece) en vez
     de irse para arriba. */
  function iniciarPila() {
    var pila = document.querySelector('[data-pila]');
    if (!pila) return;
    var capa = pila.querySelector('.pila__capa'), sombra = pila.querySelector('.pila__sombra');
    var sig = pila.nextElementSibling;
    var grande = window.matchMedia('(min-width: 64rem) and (min-height: 44rem)');
    if (!capa || !sombra || !sig) return;
    var pedido = 0, cabecera = document.querySelector('.cabecera');
    // Dónde se queda fija: debajo de la cabecera si entra entera; si es más
    // alta que la ventana, más arriba, para que su parte de abajo (el botón)
    // se vea antes de que la tape la sección siguiente.
    function ajustarTope() {
      if (!grande.matches) { pila.style.top = ''; return; }
      var hc = cabecera ? cabecera.offsetHeight : 72;
      pila.style.top = Math.min(hc, (window.innerHeight || 0) - pila.offsetHeight) + 'px';
    }
    function aplicar() {
      pedido = 0;
      if (!grande.matches) { capa.style.transform = ''; sombra.style.opacity = '0'; pila.style.visibility = ''; return; }
      var vh = window.innerHeight || 1;
      var p = Math.min(1, Math.max(0, 1 - sig.getBoundingClientRect().top / vh));
      var achica = quieto.matches ? 0 : 0.1;
      capa.style.transform = p > 0 && achica ? 'scale(' + (1 - achica * p).toFixed(4) + ')' : '';
      sombra.style.opacity = (0.55 * p).toFixed(3);
      // Tapada del todo: la portada entera (capa y sombra) deja de pintarse y
      // sus enlaces salen del Tab. Si quedara la sombra, se vería gris detrás
      // de las secciones que no tienen fondo propio.
      pila.style.visibility = p >= 1 ? 'hidden' : '';
    }
    function pedir() { if (!pedido) pedido = requestAnimationFrame(aplicar); }
    // Solo se engancha en pantallas grandes: en el teléfono la portada no
    // queda fija y medirla al cargar es trabajo tirado (y caro).
    var activo = false;
    function activar() {
      if (activo) return;
      activo = true;
      window.addEventListener('scroll', pedir, { passive: true });
      window.addEventListener('resize', function () { ajustarTope(); pedir(); });
      if ('ResizeObserver' in window) new ResizeObserver(ajustarTope).observe(pila);
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(ajustarTope);
      ajustarTope();
      pedir();
    }
    if (grande.matches) activar();
    grande.addEventListener('change', function () { if (grande.matches) activar(); else { ajustarTope(); pedir(); } });
  }

  /* --------------------------------------------- tira de pasos: entrada */
  function iniciarTira() {
    var t = document.querySelector('[data-tira]');
    if (!t) return;
    if (!('IntersectionObserver' in window)) { t.classList.add('visible'); return; }
    var io = new IntersectionObserver(function (en) {
      if (en[0].isIntersecting) { t.classList.add('visible'); io.disconnect(); }
    }, { rootMargin: '0px 0px -20% 0px' });
    io.observe(t);
  }

  /* --------------------------------- el teléfono de la portada se inclina
     Sigue al puntero con un resorte (no salta) y vuelve al centro al irse. */
  function iniciarInclinacion() {
    var tel = document.querySelector('.pista__tel .telefono');
    var zona = document.querySelector('.hero--pista');
    if (!tel || !zona) return;
    var fino = window.matchMedia('(pointer: fine)');
    if (!fino.matches || quieto.matches) return;
    var meta = { rx: 0, ry: 0, gx: 50, gy: 30, b: 0 }, ahora = { rx: 0, ry: 0, gx: 50, gy: 30, b: 0 };
    var pedido = 0;
    function paso() {
      pedido = 0;
      var listo = true;
      for (var k in meta) {
        ahora[k] += (meta[k] - ahora[k]) * 0.12;
        if (Math.abs(meta[k] - ahora[k]) > 0.01) listo = false;
      }
      tel.style.setProperty('--rx', ahora.rx.toFixed(2) + 'deg');
      tel.style.setProperty('--ry', ahora.ry.toFixed(2) + 'deg');
      tel.style.setProperty('--gx', ahora.gx.toFixed(1) + '%');
      tel.style.setProperty('--gy', ahora.gy.toFixed(1) + '%');
      tel.style.setProperty('--brillo', ahora.b.toFixed(3));
      if (!listo) pedido = requestAnimationFrame(paso);
    }
    function pedir() { if (!pedido) pedido = requestAnimationFrame(paso); }
    zona.addEventListener('pointermove', function (e) {
      var r = tel.getBoundingClientRect();
      var x = (e.clientX - (r.left + r.width / 2)) / (window.innerWidth / 2);
      var y = (e.clientY - (r.top + r.height / 2)) / (window.innerHeight / 2);
      x = Math.max(-1, Math.min(1, x)); y = Math.max(-1, Math.min(1, y));
      meta.ry = x * 9; meta.rx = -y * 7;
      meta.gx = 50 + x * 45; meta.gy = 35 + y * 40; meta.b = 1;
      pedir();
    });
    zona.addEventListener('pointerleave', function () {
      meta.rx = 0; meta.ry = 0; meta.b = 0; pedir();
    });
  }

  /* ------------------------- los pasos de "Cómo funciona" se inclinan */
  function iniciarPasos() {
    if (!window.matchMedia('(min-width: 64rem) and (pointer: fine)').matches || quieto.matches) return;
    document.querySelectorAll('.tira__paso').forEach(function (p) {
      p.addEventListener('pointermove', function (e) {
        var r = p.getBoundingClientRect();
        var x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
        p.style.setProperty('--ry', (x * 10).toFixed(2) + 'deg');
        p.style.setProperty('--rx', (-y * 10).toFixed(2) + 'deg');
      });
      p.addEventListener('pointerleave', function () { p.style.removeProperty('--rx'); p.style.removeProperty('--ry'); });
    });
  }

  function arrancar() {
    iniciarInclinacion();
    iniciarPasos();
    iniciarPila();
    iniciarCuadros();
    iniciarTira();
    // Las curvas no compiten con la primera pintura.
    var luego = function () {
      var idle = window.requestIdleCallback || function (f) { return setTimeout(f, 300); };
      idle(iniciarCurvas, { timeout: 2000 });
    };
    if (document.readyState === 'complete') luego(); else window.addEventListener('load', luego, { once: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', arrancar);
  else arrancar();
})();
