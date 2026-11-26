import { AfterViewInit, Component, ElementRef, Input, NgZone, OnDestroy, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { IonicModule } from '@ionic/angular';

// Marco común de las pantallas sin sesión (entrar, crear cuenta, recuperar
// contraseña, solicitud de empresa).
//
// En el teléfono es una sola columna, con las curvas de nivel de la portada de
// fondo. En escritorio suma a la izquierda un panel de marca con la ruta
// Liberia – La Cruz en maqueta 3D: la misma pieza que buxci.com, para que
// quien llega desde la web siga en la misma marca.
interface EscenaRuta { mover(f: number): void; destruir(): void; }

// Archivos de la portada, que viajan en el mismo build (angular.json copia
// landing/ a /portada). Fuera del empaquetado de Angular a propósito: three.js
// pesa y solo se pide en escritorio.
const MODULO_3D = '/portada/js/ruta3d.min.js';
const DATOS_RUTA = '/portada/datos/ruta-liberia-la-cruz.json';
const DATOS_BUS = '/portada/datos/bus-buxci.json';
const VUELTA_S = 90; // segundos que tarda el bus en ir de punta a punta

@Component({
  selector: 'app-auth-shell',
  templateUrl: './auth-shell.component.html',
  styleUrls: ['./auth-shell.component.scss'],
  standalone: true,
  imports: [CommonModule, RouterModule, IonicModule],
})
export class AuthShellComponent implements AfterViewInit, OnDestroy {
  // Ruta a la que vuelve la flecha. Sin valor no se muestra (pantalla de entrada).
  @Input() back: string | null = null;
  @ViewChild('maqueta') maqueta?: ElementRef<HTMLElement>;

  conMaqueta = false;
  private escena: EscenaRuta | null = null;
  private apagado = false;
  private cuadro = 0;

  constructor(private zone: NgZone) {}

  ngAfterViewInit(): void {
    // El panel de marca solo existe desde 992 px (ver el .scss).
    if (!window.matchMedia('(min-width: 992px)').matches) return;
    // Fuera de la zona de Angular: un requestAnimationFrame por cuadro no
    // tiene que disparar la detección de cambios de toda la app.
    this.zone.runOutsideAngular(() => this.cargarMaqueta());
  }

  ngOnDestroy(): void {
    this.apagado = true;
    cancelAnimationFrame(this.cuadro);
    this.escena?.destruir();
    this.escena = null;
  }

  private async cargarMaqueta(): Promise<void> {
    try {
      const url: string = MODULO_3D;
      const [modulo, ruta] = await Promise.all([
        import(/* webpackIgnore: true */ url),
        fetch(DATOS_RUTA).then((r) => { if (!r.ok) throw new Error('ruta ' + r.status); return r.json(); }),
      ]);
      if (this.apagado || !this.maqueta) return;
      const quieto = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const escena: EscenaRuta = await modulo.crearEscena(this.maqueta.nativeElement, {
        trazado: ruta.trazado, paradas: ruta.paradas, urlBus: DATOS_BUS, quieto,
      });
      if (this.apagado) { escena.destruir(); return; }
      this.escena = escena;
      this.zone.run(() => { this.conMaqueta = true; });

      let f = quieto ? 0.35 : 0.04;
      escena.mover(f);
      if (quieto) return;
      let antes = 0;
      const paso = (t: number) => {
        if (this.apagado) return;
        const dt = antes ? Math.min(0.1, (t - antes) / 1000) : 0;
        antes = t;
        f += dt / VUELTA_S;
        if (f > 1) f = 0;
        escena.mover(f);
        this.cuadro = requestAnimationFrame(paso);
      };
      this.cuadro = requestAnimationFrame(paso);
    } catch (e) {
      // Sin WebGL o sin los archivos de la portada: queda el esquema en SVG.
      console.warn('Login: la maqueta 3D no está disponible', e);
    }
  }
}
