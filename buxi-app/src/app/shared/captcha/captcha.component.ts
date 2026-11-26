import { Component, ElementRef, EventEmitter, Input, NgZone, OnDestroy, AfterViewInit, Output, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { environment } from '../../../environments/environment';

// Captcha de Cloudflare Turnstile para las pantallas de acceso (entrar, crear
// cuenta, recuperar contraseña). Casi siempre se resuelve solo, sin clics.
//
// Por qué en las tres y no solo en el registro: cuando se activa la
// protección con captcha en Supabase Auth, Supabase lo exige en TODOS esos
// pedidos. Si el login no mandara el token, nadie podría entrar.
//
// Sin clave (environment.turnstileSiteKey vacío) no dibuja nada y emite
// `null`: hoy, en producción, todo sigue como antes. Orden para activarlo:
//   1) poner la clave pública del sitio en environment.prod.ts y publicar;
//   2) recién después, activar el captcha en Supabase con la clave secreta.

interface Turnstile {
  render(el: HTMLElement, opciones: Record<string, unknown>): string;
  reset(id?: string): void;
  remove(id?: string): void;
}
declare global {
  interface Window { turnstile?: Turnstile; }
}

const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

@Component({
  selector: 'app-captcha',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="captcha" *ngIf="activo">
      <div #caja></div>
      <span class="auth-err" role="alert" *ngIf="error">No se pudo cargar la verificación. Recargá la página e intentá de nuevo.</span>
    </div>
  `,
  styles: [`
    .captcha { display: grid; justify-items: center; gap: 8px; margin: 4px 0 16px; min-height: 65px; }
  `],
})
export class CaptchaComponent implements AfterViewInit, OnDestroy {
  /** El token vigente, o `null` mientras no hay (o si venció). */
  @Output() token = new EventEmitter<string | null>();
  /** Qué formulario es (login, registro…): Turnstile lo devuelve al verificar,
      así un token de un formulario no sirve en otro. 1 a 32 letras, números,
      guiones o guiones bajos. */
  @Input() accion = 'acceso';
  @ViewChild('caja') caja?: ElementRef<HTMLElement>;

  readonly activo = !!environment.turnstileSiteKey;
  error = false;

  /** Si el widget no pudo cargar (red, bloqueador, dominio no habilitado), la
      pantalla no se traba esperando un token que nunca va a llegar: se manda
      igual y el servidor decide. Con el captcha apagado en Supabase, entra. */
  get fallo(): boolean { return this.error; }
  private id: string | null = null;

  constructor(private zone: NgZone) {}

  ngAfterViewInit(): void {
    if (this.activo) this.cargar();
  }

  ngOnDestroy(): void {
    if (this.id && window.turnstile) window.turnstile.remove(this.id);
  }

  /** Un token sirve una sola vez: después de cada intento se pide otro. */
  reiniciar(): void {
    this.token.emit(null);
    if (this.id && window.turnstile) window.turnstile.reset(this.id);
  }

  private cargar(): void {
    if (window.turnstile) { this.dibujar(); return; }
    let script = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SCRIPT}"]`);
    if (!script) {
      script = document.createElement('script');
      script.src = TURNSTILE_SCRIPT;
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }
    script.addEventListener('load', () => this.dibujar());
    script.addEventListener('error', () => this.zone.run(() => { this.error = true; }));
  }

  private dibujar(): void {
    const el = this.caja?.nativeElement;
    if (!el || !window.turnstile || this.id) return;
    this.id = window.turnstile.render(el, {
      sitekey: environment.turnstileSiteKey,
      action: this.accion,
      theme: 'dark',
      language: 'es',
      // Los callbacks llegan desde fuera de Angular.
      callback: (t: string) => this.zone.run(() => { this.error = false; this.token.emit(t); }),
      'expired-callback': () => this.zone.run(() => this.token.emit(null)),
      'error-callback': () => this.zone.run(() => { this.error = true; this.token.emit(null); }),
    });
  }
}
