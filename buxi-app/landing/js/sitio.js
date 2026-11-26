/* Buxci · portada. Sin dependencias: menú, recorrido de la cabecera, sección
   activa, buscador de tarifas ARESEP y carga diferida de la demo del mapa. */
(function () {
  'use strict';

  var SUPABASE_URL = 'https://gduxelmqqnqupimfcdeb.supabase.co';
  // Clave publicable: la misma que usa la app en el navegador. Solo lee lo
  // que la base deja leer sin cuenta (acá, las tarifas vigentes de ARESEP).
  var SUPABASE_CLAVE = 'sb_publishable_s8kfM1PQVM125VtKlCK2uA_ZwGgA-d8';

  var menosMovimiento = window.matchMedia('(prefers-reduced-motion: reduce)');

  /* ------------------------------------------------------------ menú */
  function iniciarMenu() {
    var boton = document.querySelector('.menu-boton');
    var nav = document.getElementById('nav');
    if (!boton || !nav) return;
    var escritorio = window.matchMedia('(min-width: 64rem)');

    function abrir(si) {
      boton.setAttribute('aria-expanded', si ? 'true' : 'false');
      boton.setAttribute('aria-label', si ? 'Cerrar el menú' : 'Abrir el menú');
      // Con JS el menú se muestra y oculta con una clase, para que pueda animar
      // (con el atributo hidden pasaría a display: none de golpe).
      nav.classList.toggle('abierto', si);
      document.documentElement.style.overflow = si && !escritorio.matches ? 'hidden' : '';
    }
    nav.removeAttribute('hidden');
    abrir(false);
    boton.addEventListener('click', function () { abrir(boton.getAttribute('aria-expanded') !== 'true'); });
    nav.addEventListener('click', function (e) {
      if (e.target.closest('a') && !escritorio.matches) abrir(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && boton.getAttribute('aria-expanded') === 'true') { abrir(false); boton.focus(); }
    });
    document.addEventListener('click', function (e) {
      if (boton.getAttribute('aria-expanded') !== 'true') return;
      if (!nav.contains(e.target) && !boton.contains(e.target)) abrir(false);
    });
    var alCambiar = function () { abrir(false); };
    if (escritorio.addEventListener) escritorio.addEventListener('change', alCambiar); else escritorio.addListener(alCambiar);
  }

  /* -------------------------------------- cabecera: borde y recorrido */
  function iniciarCabecera() {
    var cab = document.getElementById('cabecera');
    if (!cab) return;
    var linea = cab.querySelector('.recorrido__linea');
    var pendiente = false;
    function pintar() {
      pendiente = false;
      var y = window.scrollY || window.pageYOffset;
      cab.classList.toggle('con-borde', y > 8);
      if (linea) {
        var total = document.documentElement.scrollHeight - window.innerHeight;
        var p = total > 0 ? Math.min(1, Math.max(0, y / total)) : 0;
        linea.style.transform = 'scaleX(' + p.toFixed(4) + ')';
      }
    }
    window.addEventListener('scroll', function () {
      if (!pendiente) { pendiente = true; window.requestAnimationFrame(pintar); }
    }, { passive: true });
    window.addEventListener('resize', pintar);
    pintar();
  }

  /* ------------------------------------------- sección activa en el menú */
  function iniciarSeccionActiva() {
    if (!('IntersectionObserver' in window)) return;
    var enlaces = Array.prototype.slice.call(document.querySelectorAll('.nav a[href^="#"]'));
    if (!enlaces.length) return;
    var porId = {};
    enlaces.forEach(function (a) { porId[a.getAttribute('href').slice(1)] = a; });
    var io = new IntersectionObserver(function (entradas) {
      entradas.forEach(function (en) {
        if (!en.isIntersecting) return;
        enlaces.forEach(function (x) { x.removeAttribute('aria-current'); });
        // Arriba de todo (el hero) ningún ítem queda marcado.
        var a = porId[en.target.id];
        if (a) a.setAttribute('aria-current', 'true');
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    Object.keys(porId).forEach(function (id) {
      var s = document.getElementById(id);
      if (s) io.observe(s);
    });
    var hero = document.querySelector('.hero');
    if (hero) io.observe(hero);
  }

  /* --------------------------------------------- tarifas de ARESEP */
  var MINUSCULAS = { de: 1, del: 1, la: 1, las: 1, los: 1, el: 1, y: 1, a: 1, en: 1, por: 1, con: 1 };
  var SIGLAS = { UCR: 1, UNA: 1, TEC: 1, CCSS: 1, INS: 1, ICE: 1, MOPT: 1, UNED: 1, II: 1, III: 1, IV: 1 };
  var TILDES = {
    minima: 'mínima', jose: 'josé', limon: 'limón', ramon: 'ramón', paraiso: 'paraíso', belen: 'belén', tibas: 'tibás',
    aserri: 'aserrí', guacimo: 'guácimo', poas: 'poás', turrucares: 'turrúcares', sarapiqui: 'sarapiquí', estacion: 'estación',
    sanchez: 'sánchez', rodriguez: 'rodríguez', catolica: 'católica', maria: 'maría', corazon: 'corazón', jesus: 'jesús',
    angeles: 'ángeles', quiros: 'quirós', perez: 'pérez', gonzalez: 'gonzález', colon: 'colón', leon: 'león'
  };
  // "LIBERIA-LA CRUZ" → "Liberia – La Cruz" (igual que src/app/core/utils/aresep.ts)
  function titulo(texto) {
    if (!texto) return '';
    return String(texto).trim().split(/\s*-\s*/).filter(Boolean).map(function (tramo) {
      return tramo.split(/\s+/).map(function (p, i) {
        if (!p) return p;
        if (SIGLAS[p.toUpperCase()]) return p.toUpperCase();
        var baja = p.toLocaleLowerCase('es-CR');
        baja = TILDES[baja] || baja;
        if (i > 0 && MINUSCULAS[baja]) return baja;
        return baja.charAt(0).toLocaleUpperCase('es-CR') + baja.slice(1);
      }).join(' ');
    }).join(' – ');
  }
  function operadores(t) {
    return (t.operadores || '').split('/').map(function (o) {
      return titulo(o.split(':').slice(1).join(':').trim()).replace(/\bS\. ?A\.?$/i, 'S.A.');
    }).filter(Boolean).join(', ');
  }
  function colones(n) {
    if (n === null || n === undefined) return '—';
    return '₡' + Math.round(n).toLocaleString('es-CR');
  }
  function adultoMayor(n) {
    if (n === null || n === undefined) return 'sin dato';
    return n === 0 ? 'gratis' : colones(n);
  }

  function iniciarTarifas() {
    var caja = document.querySelector('[data-tarifas]');
    if (!caja) return;
    var input = caja.querySelector('input');
    var lista = caja.querySelector('[data-lista-tarifa]');
    var estado = caja.querySelector('[data-estado-tarifa]');
    var espera = null;
    var turno = 0;

    function limpiar() { while (lista.firstChild) lista.removeChild(lista.firstChild); }
    function fila(t) {
      var li = document.createElement('li');
      var ruta = document.createElement('div');
      ruta.className = 'tarifas__ruta';
      var nombre = document.createElement('strong');
      nombre.textContent = 'Ruta ' + t.codigo_ruta + ' · ' + titulo(t.nombre_fraccionamiento);
      var op = document.createElement('span');
      op.textContent = operadores(t) || titulo(t.nombre_ruta);
      ruta.appendChild(nombre);
      ruta.appendChild(op);
      var precio = document.createElement('div');
      precio.className = 'tarifas__precio';
      var b = document.createElement('b');
      b.textContent = colones(t.tarifa_regular);
      var am = document.createElement('span');
      am.textContent = 'adulto mayor: ' + adultoMayor(t.tarifa_adulto_mayor);
      precio.appendChild(b);
      precio.appendChild(am);
      li.appendChild(ruta);
      li.appendChild(precio);
      return li;
    }

    async function buscar(q, n, ejemplo) {
      // Solo letras (con tildes), números, espacios y guiones: cualquier otro
      // carácter (& # ? = , ( ) * …) podría romper la URL o el filtro or=.
      // ARESEP escribe casi todo sin tilde ("SAN JOSE" 1.527 veces, "SAN JOSÉ" 2):
      // se quitan las tildes de las vocales, pero no la de la ñ.
      var limpio = q.normalize('NFD').replace(/́/g, '').normalize('NFC')
        .replace(/[^\p{L}\p{N}\s-]/gu, ' ').replace(/\s+/g, ' ').trim();
      if (limpio.length < 2) { limpiar(); estado.textContent = ''; return; }
      estado.textContent = 'Buscando en las tarifas de ARESEP…';
      var filtro = 'or=(codigo_ruta.ilike.' + limpio + ',nombre_ruta.ilike.*' + limpio + '*,nombre_fraccionamiento.ilike.*' + limpio + '*)';
      var url = SUPABASE_URL + '/rest/v1/tarifas_aresep?select=codigo_ruta,nombre_ruta,nombre_fraccionamiento,tarifa_regular,tarifa_adulto_mayor,operadores'
        + '&vigente=eq.true&' + encodeURI(filtro).replace(/#/g, '%23')
        + '&order=codigo_ruta.asc,tarifa_regular.desc&limit=6';
      try {
        var r = await fetch(url, { headers: { apikey: SUPABASE_CLAVE, Accept: 'application/json' } });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        var datos = await r.json();
        if (n !== turno) return;
        limpiar();
        if (!datos.length) { estado.textContent = 'No la encontramos. Probá con otra parte del nombre o con el número de la ruta.'; return; }
        datos.forEach(function (t) { lista.appendChild(fila(t)); });
        if (ejemplo) estado.textContent = 'Ejemplo con «' + q + '». Escribí el número o el nombre de tu ruta.';
        else estado.textContent = datos.length === 1 ? '1 tramo encontrado.' : datos.length + ' tramos encontrados.';
      } catch (e) {
        if (n !== turno) return;
        limpiar();
        estado.textContent = 'No pudimos consultar las tarifas ahora. Probá de nuevo en un momento.';
      }
    }

    input.addEventListener('input', function () {
      clearTimeout(espera);
      var n = ++turno;
      var q = input.value;
      espera = setTimeout(function () { buscar(q, n); }, 300);
    });

    // Un ejemplo real al llegar a la sección, para que no quede un campo vacío
    // sin contexto. Se pide recién ahí: no compite con la carga de la página.
    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (en) {
        if (!en.some(function (x) { return x.isIntersecting; })) return;
        io.disconnect();
        if (!input.value.trim()) buscar('Liberia', ++turno, true);
      }, { rootMargin: '200px 0px' });
      io.observe(caja);
    }
  }

  /* --------------------------------------- demo: se carga al acercarse */
  function cargar(tag, attrs) {
    return new Promise(function (ok, mal) {
      var el = document.createElement(tag);
      Object.keys(attrs).forEach(function (k) { el[k] = attrs[k]; });
      el.onload = ok;
      el.onerror = mal;
      document.head.appendChild(el);
    });
  }
  function iniciarDemo() {
    var demo = document.querySelector('[data-demo]');
    if (!demo) return;
    var empezada = false;
    function empezar() {
      if (empezada) return;
      empezada = true;
      // demo.js pide la maqueta 3D (ruta3d.min.js) por su cuenta.
      cargar('script', { src: '/portada/js/demo.js' })
        .catch(function () {
          var est = demo.querySelector('[data-estado]');
          if (est) est.textContent = 'No pudimos cargar la demostración.';
        });
    }
    if (!('IntersectionObserver' in window)) { empezar(); return; }
    var io = new IntersectionObserver(function (en) {
      if (en.some(function (x) { return x.isIntersecting; })) { io.disconnect(); empezar(); }
    }, { rootMargin: '300px 0px' });
    io.observe(demo);
  }

  /* --------------------------------------------------- anclas internas
     Las secciones de abajo se pintan recién al acercarse (content-visibility
     en sitio.css). Para saltar a una, primero se pintan todas y después se
     mide: si no, el destino se calcula con alturas estimadas y queda corto. */
  function irA(destino, suave) {
    document.documentElement.classList.add('sin-diferir');
    window.requestAnimationFrame(function () {
      // 'instant' y no 'auto': con scroll-behavior: smooth en el CSS, 'auto' también anima.
      destino.scrollIntoView({ behavior: suave && !menosMovimiento.matches ? 'smooth' : 'instant', block: 'start' });
    });
    // En el camino pueden crecer cosas (el ejemplo de tarifas, imágenes que
    // terminan de cargar). Al terminar el scroll, si el destino se movió, se
    // corrige una vez, sin animación.
    var corregido = false;
    function corregir() {
      if (corregido) return;
      corregido = true;
      window.removeEventListener('scrollend', corregir);
      var margen = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
      if (Math.abs(destino.getBoundingClientRect().top - margen) > 4) destino.scrollIntoView({ behavior: 'instant', block: 'start' });
    }
    if ('onscrollend' in window) window.addEventListener('scrollend', corregir);
    setTimeout(corregir, suave ? 1600 : 600);
  }
  function iniciarAnclas() {
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      var a = e.target.closest && e.target.closest('a[href^="#"]');
      if (!a) return;
      var id = a.getAttribute('href').slice(1);
      var destino = id && document.getElementById(id);
      if (!destino) return;
      e.preventDefault();
      if (history.pushState) history.pushState(null, '', '#' + id);
      irA(destino, true);
      // Para el teclado y los lectores de pantalla, el foco va al destino.
      if (!destino.hasAttribute('tabindex')) destino.setAttribute('tabindex', '-1');
      destino.focus({ preventScroll: true });
    });
    if (location.hash.length > 1) {
      var inicial = document.getElementById(decodeURIComponent(location.hash.slice(1)));
      if (inicial) {
        irA(inicial, false);
        // Las fuentes y las imágenes de arriba terminan de cargar después.
        window.addEventListener('load', function () {
          window.requestAnimationFrame(function () {
            var margen = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
            if (Math.abs(inicial.getBoundingClientRect().top - margen) > 4) {
              inicial.scrollIntoView({ behavior: 'instant', block: 'start' });
            }
          });
        });
      }
    }
  }

  /* --------------------------------------- recorrido por pestañas (tour)
     Patrón de pestañas ARIA: flechas para moverse, Inicio/Fin a los
     extremos. Cada pestaña muestra su panel y su captura. Nada avanza solo. */
  function iniciarTour() {
    var tour = document.querySelector('[data-tour]');
    if (!tour) return;
    var pestanas = Array.prototype.slice.call(tour.querySelectorAll('[role="tab"]'));
    var imgs = Array.prototype.slice.call(tour.querySelectorAll('[data-tour-img]'));
    var siguiente = tour.querySelector('[data-siguiente]');
    var lista = tour.querySelector('[role="tablist"]');
    // El panel se encuentra por aria-labelledby: las pestañas no llevan
    // aria-controls, que ningún lector de pantalla usa.
    function panelDe(p) { return tour.querySelector('[role="tabpanel"][aria-labelledby="' + p.id + '"]'); }

    function elegir(i, enfocar) {
      tour.classList.add('tocado');
      pestanas.forEach(function (p, k) {
        var si = k === i;
        p.setAttribute('aria-selected', si ? 'true' : 'false');
        p.tabIndex = si ? 0 : -1;
        var panel = panelDe(p);
        if (!panel) return;
        // until-found: la búsqueda del navegador encuentra el texto de los
        // paneles ocultos. Donde no existe, queda como hidden común.
        if (si) panel.removeAttribute('hidden'); else panel.hidden = 'until-found';
        // Los paneles no tienen nada enfocable: solo el visible entra al Tab.
        if (si) panel.tabIndex = 0; else panel.removeAttribute('tabindex');
      });
      var cual = pestanas[i].getAttribute('data-img');
      imgs.forEach(function (im) { im.classList.toggle('es-activa', im.getAttribute('data-tour-img') === cual); });
      // Solo desliza la fila de pestañas, no la página.
      try { pestanas[i].scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' }); } catch (e) {}
      if (enfocar) pestanas[i].focus({ preventScroll: true });
    }

    // Si la búsqueda del navegador encuentra texto en un panel oculto, se
    // elige su pestaña para que la imagen y la pestaña marcada coincidan.
    pestanas.forEach(function (p, i) {
      var panel = panelDe(p);
      if (panel) panel.addEventListener('beforematch', function () { elegir(i, false); });
    });

    // Bordes desvanecidos sin animaciones atadas al scroll.
    if (lista && window.CSS && CSS.supports && !CSS.supports('animation-timeline', 'scroll()') && 'IntersectionObserver' in window) {
      var primera = pestanas[0], ultima = pestanas[pestanas.length - 1];
      var bordes = new IntersectionObserver(function (en) {
        en.forEach(function (x) { lista.classList.toggle(x.target === primera ? 'mas-inicio' : 'mas-fin', x.intersectionRatio < 1); });
      }, { root: lista, threshold: 1, rootMargin: '1px' });
      bordes.observe(primera);
      bordes.observe(ultima);
    }
    function actual() { return pestanas.findIndex(function (p) { return p.getAttribute('aria-selected') === 'true'; }); }

    pestanas.forEach(function (p, i) {
      p.addEventListener('click', function () { elegir(i, false); });
      p.addEventListener('keydown', function (e) {
        var n = pestanas.length, k = null;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') k = (i + 1) % n;
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') k = (i - 1 + n) % n;
        else if (e.key === 'Home') k = 0;
        else if (e.key === 'End') k = n - 1;
        if (k === null) return;
        e.preventDefault();
        elegir(k, true);
      });
    });
    if (siguiente) siguiente.addEventListener('click', function () { elegir((actual() + 1) % pestanas.length, false); });
  }

  /* ------------------------------------- pizarra de salidas del cierre */
  function iniciarSalidas() {
    var t = document.querySelectorAll('[data-girar]');
    if (!t.length) return;
    if (!('IntersectionObserver' in window)) { t.forEach(function (x) { x.classList.add('visible'); }); return; }
    var io = new IntersectionObserver(function (en) {
      en.forEach(function (x) { if (x.isIntersecting) { x.target.classList.add('visible'); io.unobserve(x.target); } });
    }, { threshold: 0.6 });
    t.forEach(function (x) { io.observe(x); });
  }

  /* ------------------------------------------------------------- año */
  function iniciarAnio() {
    var a = document.querySelector('[data-anio]');
    if (a) a.textContent = String(new Date().getFullYear());
  }

  window.BuxciPortada = { menosMovimiento: menosMovimiento };

  function iniciar() {
    iniciarMenu();
    iniciarAnclas();
    iniciarCabecera();
    iniciarSeccionActiva();
    iniciarTarifas();
    iniciarDemo();
    iniciarTour();
    iniciarSalidas();
    iniciarAnio();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
})();
