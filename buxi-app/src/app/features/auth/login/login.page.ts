import { ChangeDetectorRef, Component, ViewChild } from '@angular/core';
import { FormBuilder, FormGroup, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { ToastController } from '@ionic/angular';
import { SupabaseService } from '../../../core/services/supabase.service';
import { CaptchaComponent } from '../../../shared/captcha/captcha.component';
import { MENSAJE_CAPTCHA } from '../../../shared/captcha/error-captcha';
import { environment } from '../../../../environments/environment';

const FALTA_CAPTCHA = 'Falta la verificación de seguridad: si aparece la casilla de Cloudflare, marcala y probá de nuevo.';

@Component({
  selector: 'app-login',
  templateUrl: './login.page.html',
  styleUrls: ['./login.page.scss'],
  standalone: false,
})
export class LoginPage {
  loginForm: FormGroup;
  showPassword = false;
  rememberMe = false;

  // Correo de una cuenta que existe pero todavía no abrió el enlace de
  // confirmación: en vez de un error suelto, se ofrece mandarlo de nuevo.
  sinConfirmar: string | null = null;
  reenviando = false;
  reenviado = false;

  // Mientras entra, el botón lo muestra (en vez de un cartel que tapa todo).
  entrando = false;
  // El error del último intento, junto al botón. Se borra al corregir.
  errorLogin: string | null = null;

  // Captcha de Turnstile (solo si hay clave configurada; ver shared/captcha).
  @ViewChild(CaptchaComponent) captcha?: CaptchaComponent;
  captchaToken: string | null = null;
  captchaVisible = false;
  private readonly conCaptcha = !!environment.turnstileSiteKey;
  private vista = 0;

  constructor(
    private fb: FormBuilder,
    private supabase: SupabaseService,
    private router: Router,
    private toastCtrl: ToastController,
    private cambios: ChangeDetectorRef,
  ) {
    this.loginForm = this.fb.group({
      email: ['', [Validators.required, Validators.email]],
      password: ['', [Validators.required, Validators.minLength(6)]],
    });
    // Al tocar el correo o la contraseña, el error del intento anterior ya no
    // describe lo que hay escrito: se saca.
    this.loginForm.valueChanges.subscribe(() => { if (this.errorLogin) this.errorLogin = null; });
  }

  // Ionic puede conservar el login en el DOM. Cada visita monta un widget nuevo.
  ionViewDidEnter() {
    this.captchaVisible = true;
  }

  ionViewWillLeave() {
    this.vista++;
    this.captchaVisible = false;
    this.captchaToken = null;
    this.errorLogin = null;
    this.entrando = false;
    this.reenviando = false;
    // Quitá el widget antes de que Ionic desacople la vista de Angular.
    this.cambios.detectChanges();
  }

  alToken(t: string | null) {
    if (!this.captchaVisible) return;
    this.captchaToken = t;
    if (t && (this.errorLogin === FALTA_CAPTCHA || this.errorLogin === MENSAJE_CAPTCHA)) this.errorLogin = null;
  }

  private async esperarCaptcha(vista: number): Promise<boolean> {
    if (!this.conCaptcha) return true;
    // Si Cloudflare sigue verificando al tocar el botón, dale hasta 8 segundos.
    for (let i = 0; i < 40 && vista === this.vista && !this.captchaToken && !this.captcha?.fallo; i++) {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    if (vista !== this.vista) return false;
    if (this.captchaToken) return true;
    this.errorLogin = this.captcha?.fallo ? MENSAJE_CAPTCHA : FALTA_CAPTCHA;
    return false;
  }

  togglePassword() {
    this.showPassword = !this.showPassword;
  }

  async onLogin() {
    if (this.loginForm.invalid) {
      this.loginForm.markAllAsTouched();
      return;
    }

    if (!this.captchaVisible || this.entrando || this.reenviando) return;
    this.entrando = true;
    this.errorLogin = null;
    const vista = this.vista;
    const { email, password } = this.loginForm.value;
    let enviado = false;

    try {
      if (!(await this.esperarCaptcha(vista)) || vista !== this.vista) return;
      enviado = true;
      await this.supabase.signIn(email, password, this.captchaToken);
      if (vista !== this.vista) return;

      let profile = null;
      try {
        profile = await this.supabase.getProfile();
      } catch {}
      if (vista !== this.vista) return;

      if (profile) {
        this.navigateByRole(profile.rol);
      } else {
        this.router.navigate(['/passenger/map'], { replaceUrl: true });
      }
    } catch (error: any) {
      if (vista !== this.vista) return;
      if (error?.message?.includes('Email not confirmed')) {
        this.sinConfirmar = email.trim();
        this.reenviado = false;
        return;
      }
      // El motivo exacto queda en la consola: el mensaje de la pantalla es
      // para la persona, pero sin esto un rechazo raro no se puede averiguar.
      console.warn('[buxi] login rechazado:', error?.code || error?.status || '', error?.message || error);
      this.errorLogin = this.getErrorMessage(error);
    } finally {
      if (vista === this.vista) {
        this.entrando = false;
        if (enviado) this.captcha?.reiniciar();
      }
    }
  }

  async onGoogleLogin() {
    try {
      await this.supabase.signInWithGoogle();
    } catch (error: any) {
      this.errorLogin = 'No se pudo entrar con Google. Probá de nuevo.';
    }
  }

  private navigateByRole(rol: string) {
    switch (rol) {
      case 'chofer':
        this.router.navigate(['/chofer/home'], { replaceUrl: true });
        break;
      case 'admin_empresa':
        this.router.navigate(['/empresa/dashboard'], { replaceUrl: true });
        break;
      case 'admin_jirb':
        this.router.navigate(['/admin/dashboard'], { replaceUrl: true });
        break;
      default:
        this.router.navigate(['/passenger/map'], { replaceUrl: true });
    }
  }

  async reenviarConfirmacion() {
    if (!this.captchaVisible || !this.sinConfirmar || this.reenviando || this.entrando) return;
    const email = this.sinConfirmar;
    const vista = this.vista;
    let enviado = false;
    this.reenviando = true;
    this.errorLogin = null;
    try {
      if (!(await this.esperarCaptcha(vista)) || vista !== this.vista) return;
      enviado = true;
      await this.supabase.reenviarConfirmacion(email, this.captchaToken);
      if (vista === this.vista) this.reenviado = true;
    } catch (e: any) {
      if (vista !== this.vista) return;
      const toast = await this.toastCtrl.create({
        message: /rate|seconds/i.test(e?.message || '')
          ? 'Ya te lo mandamos hace poco. Esperá un minuto y probá de nuevo.'
          : 'No se pudo reenviar. Probá de nuevo.',
        duration: 3000, color: 'danger', position: 'top',
      });
      if (vista === this.vista) await toast.present();
    } finally {
      if (vista === this.vista) {
        this.reenviando = false;
        if (enviado) this.captcha?.reiniciar();
      }
    }
  }

  private getErrorMessage(error: any): string {
    // Supabase rechazó la verificación de Cloudflare: el token venció, ya se
    // había usado, o no lo pudo validar. Antes caía en "Error al iniciar
    // sesión" y no había forma de saber que era eso.
    if (error?.code === 'captcha_failed' || /captcha/i.test(error?.message || '')) {
      const motivo = /\(([^)]+)\)/.exec(error?.message || '')?.[1];
      return 'No se pudo confirmar la verificación de seguridad. Esperá a que el recuadro de Cloudflare diga «¡Operación exitosa!» y probá de nuevo.'
        + (motivo ? ` (${motivo})` : '');
    }
    if (error?.message?.includes('Invalid login credentials')) {
      return 'El correo o la contraseña no coinciden. Revisalos o recuperá tu contraseña.';
    }
    if (/rate|too many/i.test(error?.message || '')) {
      return 'Demasiados intentos seguidos. Esperá un minuto y probá de nuevo.';
    }
    if (/fetch|network|Failed to/i.test(error?.message || '')) {
      return 'Sin conexión. Revisá tu internet y probá de nuevo.';
    }
    if (error?.message?.includes('Email not confirmed')) {
      return 'Tenés que confirmar tu correo electrónico';
    }
    return 'Error al iniciar sesión. Intentá de nuevo.';
  }
}
