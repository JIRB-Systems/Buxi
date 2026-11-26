/* Buxci · demo de la portada: la ruta Liberia – La Cruz como maqueta en 3D.
   El trazado es el real (datos/ruta-liberia-la-cruz.json) y el bus es el modelo
   propio de la marca. El viaje es simulado: avanza a una velocidad inventada y
   el tiempo corre ~60 veces más rápido que en la calle. No se conecta a ninguna
   tabla de la base. El dibujo 3D vive en ruta3d.min.js (fuente: js/fuente/). */
(function () {
  'use strict';

  var demo = document.querySelector('[data-demo]');
  if (!demo) return;

  var ACELERACION = 60;       // segundos simulados por segundo real
  var KMH_PROMEDIO = 52;      // para la llegada estimada
  var PAUSA_TERMINAL = 2500;  // ms quieto al llegar, antes de volver a salir

  var $ = function (s) { return demo.querySelector(s); };
  var el = {
    mapa: $('[data-mapa]'), respaldo: $('[data-respaldo]'), estado: $('[data-estado]'),
    pizarra: $('[data-pizarra]'), barra: $('[data-barra]'), vel: $('[data-vel]'),
    hecho: $('[data-hecho]'), falta: $('[data-falta]'), pausa: $('[data-pausa]'), reiniciar: $('[data-reiniciar]'),
    vista: $('[data-vista]')
  };
  var menosMovimiento = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var trazado = [], acumulado = [], totalKm = 0;
  var km = 0, pausado = menosMovimiento, visible = true, ultimo = 0, quietoHasta = 0;
  var escena = null, ultimaEtiqueta = '';
  // En escritorio con mouse, el scroll lleva al bus: la demo queda fija dentro
  // de un bloque alto y bajar la página lo hace avanzar de Liberia a La Cruz.
  var recorrido = document.querySelector('[data-recorrido]');
  var hitos = Array.prototype.slice.call(demo.querySelectorAll('[data-hito]'));
  var modoScroll = window.matchMedia('(min-width: 64rem) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
  var porScroll = false, kmMeta = 0, moviendo = false;

  /* ------------------------------------------------------------- geo */
  function distanciaKm(a, b) {
    var R = 6371, rad = Math.PI / 180;
    var dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function puntoEn(kmBuscado) {
    if (kmBuscado <= 0) return { p: trazado[0], rumbo: rumbo(trazado[0], trazado[1]) };
    for (var i = 1; i < acumulado.length; i++) {
      if (acumulado[i] >= kmBuscado) {
        var tramo = acumulado[i] - acumulado[i - 1] || 1e-9;
        var f = (kmBuscado - acumulado[i - 1]) / tramo;
        var a = trazado[i - 1], b = trazado[i];
        return { p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], rumbo: rumbo(a, b) };
      }
    }
    var n = trazado.length;
    return { p: trazado[n - 1], rumbo: rumbo(trazado[n - 2], trazado[n - 1]) };
  }
  function rumbo(a, b) {
    var rad = Math.PI / 180;
    var y = Math.sin((b[0] - a[0]) * rad) * Math.cos(b[1] * rad);
    var x = Math.cos(a[1] * rad) * Math.sin(b[1] * rad) - Math.sin(a[1] * rad) * Math.cos(b[1] * rad) * Math.cos((b[0] - a[0]) * rad);
    return (Math.atan2(y, x) / rad + 360) % 360;
  }

  /* ----------------------------------------------------------- panel */
  function velocidadEn(k) {
    // Más lento al salir y al llegar a las terminales; ondula en carretera.
    var borde = Math.min(k, totalKm - k);
    var base = 38 + 22 * Math.min(1, borde / 4);
    return Math.round(base + 6 * Math.sin(k / 2.3));
  }
  function pintarPanel() {
    var falta = Math.max(0, totalKm - km);
    var minutos = Math.max(0, Math.round(falta / KMH_PROMEDIO * 60));
    var dos = String(Math.min(99, minutos)).padStart(2, '0');
    var fichas = el.pizarra.querySelectorAll('.pizarra__ficha');
    girarFicha(fichas[0], dos[0]);
    girarFicha(fichas[1], dos[1]);
    var etiqueta = falta < 0.05 ? 'Llegó a la terminal' : 'Llega en ' + minutos + ' minutos';
    if (etiqueta !== ultimaEtiqueta) { el.pizarra.setAttribute('aria-label', etiqueta); ultimaEtiqueta = etiqueta; }
    el.barra.style.width = (100 * km / totalKm).toFixed(2) + '%';
    var parado = porScroll ? !moviendo : (falta < 0.05 || pausado);
    el.vel.textContent = (parado ? 0 : velocidadEn(km)) + ' km/h';
    var f = totalKm ? km / totalKm : 0;
    hitos.forEach(function (h) { h.classList.toggle('visible', Math.abs(f - parseFloat(h.dataset.hito)) < 0.07); });
    el.hecho.textContent = km.toFixed(1).replace('.', ',') + ' km';
    el.falta.textContent = falta.toFixed(1).replace('.', ',') + ' km';
  }

  // La ficha gira y el número cambia justo cuando queda de canto, como en
  // las pizarras de las terminales. Una vuelta a la vez por ficha.
  function girarFicha(ficha, valor) {
    if (ficha.dataset.valor === valor) return;
    ficha.dataset.valor = valor;
    if (menosMovimiento || !ficha.textContent.trim()) { ficha.textContent = valor; return; }
    ficha.classList.remove('gira');
    void ficha.offsetWidth;
    ficha.classList.add('gira');
    clearTimeout(ficha._t);
    ficha._t = setTimeout(function () { ficha.textContent = ficha.dataset.valor; }, 150);
  }

  /* ---------------------------------------------------------- escena */
  function crearEscena(paradas) {
    // Módulo aparte y pesado: se pide recién cuando la sección se acerca.
    import('/portada/js/ruta3d.min.js')
      .then(function (m) {
        return m.crearEscena(el.mapa, {
          trazado: trazado, paradas: paradas, urlBus: '/portada/datos/bus-buxci.json', quieto: menosMovimiento
        });
      })
      .then(function (e) {
        escena = e;
        escena.mover(km / totalKm);
        if (el.respaldo) el.respaldo.hidden = true;
        if (el.vista) el.vista.hidden = false;
        demo.classList.add('con-3d');
        avisar('');
      })
      .catch(function (e) {
        // Sin WebGL (o sin módulos): queda la captura de la app y la demo
        // sigue corriendo en el panel.
        avisar('Mostramos una captura de la app: la maqueta en 3D no está disponible en este navegador.');
        if (window.console) console.warn('maqueta 3D:', e && e.message ? e.message : e);
      });
  }
  function avisar(t) { if (el.estado) el.estado.textContent = t; }

  /* -------------------------------------------------------- animación */
  function paso(t) {
    if (!ultimo) ultimo = t;
    var dt = Math.min(0.1, (t - ultimo) / 1000);
    ultimo = t;
    if (porScroll) {
      // El bus alcanza el punto que marca el scroll con un resorte suave.
      var dif = kmMeta - km;
      moviendo = Math.abs(dif) > 0.05;
      if (moviendo || Math.abs(dif) > 0.0005) {
        km += dif * Math.min(1, dt * 5);
        pintarPanel();
        if (escena) escena.mover(km / totalKm);
      }
    } else if (!pausado && visible && t >= quietoHasta) {
      if (km >= totalKm) {
        // Terminó la espera en la terminal: sale de nuevo desde Liberia.
        km = 0;
      } else {
        km += velocidadEn(km) / 3600 * dt * ACELERACION;
        if (km >= totalKm) {
          km = totalKm;
          quietoHasta = t + PAUSA_TERMINAL;
        }
      }
      pintarPanel();
      if (escena) escena.mover(km / totalKm);
    }
    window.requestAnimationFrame(paso);
  }

  function ponerPausa(si) {
    pausado = si;
    el.pausa.setAttribute('aria-pressed', si ? 'true' : 'false');
    el.pausa.querySelector('use').setAttribute('href', si ? '#i-play' : '#i-pausa');
    el.pausa.querySelector('span').textContent = si ? 'Seguir' : 'Pausar';
    pintarPanel();
  }

  /* ----------------------------------------------------- modo scroll */
  function medirScroll() {
    if (!porScroll || !recorrido) return;
    var r = recorrido.getBoundingClientRect();
    var tope = parseFloat(getComputedStyle(demo).top) || 0;
    var largo = r.height - demo.offsetHeight;
    var f = largo > 0 ? (tope - r.top) / largo : 0;
    kmMeta = totalKm * Math.min(1, Math.max(0, f));
  }
  function ponerModo() {
    porScroll = modoScroll.matches && !!recorrido;
    demo.classList.toggle('modo-scroll', porScroll);
    if (recorrido) recorrido.classList.toggle('modo-scroll', porScroll);
    if (porScroll) medirScroll();
    // Repintar ya: si no, el panel queda con la velocidad del modo anterior
    // (38 km/h con el bus quieto) hasta el primer movimiento.
    if (totalKm) pintarPanel();
  }

  /* ---------------------------------------------------------- arranque */
  fetch('/portada/datos/ruta-liberia-la-cruz.json')
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (d) {
      trazado = d.trazado;
      acumulado = [0];
      for (var i = 1; i < trazado.length; i++) acumulado.push(acumulado[i - 1] + distanciaKm(trazado[i - 1], trazado[i]));
      totalKm = acumulado[acumulado.length - 1];
      // Con movimiento reducido, el bus queda quieto a un tercio del camino.
      km = menosMovimiento ? totalKm * 0.35 : 0;
      pintarPanel();
      ponerPausa(pausado);
      el.pausa.addEventListener('click', function () { ponerPausa(!pausado); });
      el.reiniciar.addEventListener('click', function () {
        km = 0; quietoHasta = 0; pintarPanel();
        if (escena) escena.mover(0);
      });
      if (el.vista) el.vista.addEventListener('click', function () {
        var ruta = el.vista.getAttribute('aria-pressed') !== 'true';
        el.vista.setAttribute('aria-pressed', ruta ? 'true' : 'false');
        el.vista.querySelector('span').textContent = ruta ? 'Seguir al bus' : 'Toda la ruta';
        if (escena) escena.verRuta(ruta);
      });
      if ('IntersectionObserver' in window) {
        new IntersectionObserver(function (en) { visible = en[0].isIntersecting; }, { threshold: 0.05 }).observe(demo);
      }
      document.addEventListener('visibilitychange', function () { if (document.hidden) ultimo = 0; });
      ponerModo();
      if (porScroll) km = kmMeta;
      modoScroll.addEventListener('change', ponerModo);
      window.addEventListener('scroll', medirScroll, { passive: true });
      window.addEventListener('resize', medirScroll);
      crearEscena(d.paradas || []);
      window.requestAnimationFrame(paso);
    })
    .catch(function () { avisar('No pudimos cargar la demostración.'); });
})();
