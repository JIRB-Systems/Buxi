import { Component, ViewChild } from '@angular/core';
import { FormBuilder, FormGroup, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { ToastController } from '@ionic/angular';
import { SupabaseService } from '../../../core/services/supabase.service';
import { CaptchaComponent } from '../../../shared/captcha/captcha.component';
import { environment } from '../../../../environments/environment';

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
  private readonly conCaptcha = !!environment.turnstileSiteKey;

  constructor(
    private fb: FormBuilder,
    private supabase: SupabaseService,
    private router: Router,
    private toastCtrl: ToastController,
  ) {
    this.loginForm = this.fb.group({
      email: ['', [Validators.required, Validators.email]],
      password: ['', [Validators.required, Validators.minLength(6)]],
    });
    // Al tocar el correo o la contraseña, el error del intento anterior ya no
    // describe lo que hay escrito: se saca.
    this.loginForm.valueChanges.subscribe(() => { if (this.errorLogin) this.errorLogin = null; });
  }

  // Llegó (o venció) el token del captcha. Si el aviso era que faltaba, ya
  // no aplica.
  alToken(t: string | null) {
    this.captchaToken = t;
    if (t && this.errorLogin?.startsWith('Falta la verificación')) this.errorLogin = null;
  }

  togglePassword() {
    this.showPassword = !this.showPassword;
  }

  async onLogin() {
    if (this.loginForm.invalid) {
      this.loginForm.markAllAsTouched();
      return;
    }

    if (this.entrando) return;
    this.entrando = true;
    this.errorLogin = null;

    // Después de cada intento el recuadro de Cloudflare se vuelve a verificar
    // ("Verificando…", un par de segundos). Si se toca "Iniciar sesión" justo
    // ahí, se espera el token en vez de cortar con un aviso: antes el aviso
    // "Falta la verificación" quedaba en pantalla aunque al segundo el
    // recuadro dijera "¡Operación exitosa!".
    if (this.conCaptcha && !this.captchaToken && !this.captcha?.fallo) {
      for (let i = 0; i < 40 && !this.captchaToken && !this.captcha?.fallo; i++) {
        await new Promise(r => setTimeout(r, 200));
      }
      if (!this.captchaToken && !this.captcha?.fallo) {
        this.entrando = false;
        this.errorLogin = 'Falta la verificación de seguridad: si aparece la casilla de Cloudflare, marcala y probá de nuevo.';
        return;
      }
    }

    try {
      const { email, password } = this.loginForm.value;
      await this.supabase.signIn(email, password, this.captchaToken);

      let profile = null;
      try {
        profile = await this.supabase.getProfile();
      } catch {}

      if (profile) {
        this.navigateByRole(profile.rol);
      } else {
        this.router.navigate(['/passenger/map'], { replaceUrl: true });
      }
    } catch (error: any) {
      if (error?.message?.includes('Email not confirmed')) {
        this.sinConfirmar = this.loginForm.value.email.trim();
        this.reenviado = false;
        return;
      }
      // El motivo exacto queda en la consola: el mensaje de la pantalla es
      // para la persona, pero sin esto un rechazo raro no se puede averiguar.
      console.warn('[buxi] login rechazado:', error?.code || error?.status || '', error?.message || error);
      this.errorLogin = this.getErrorMessage(error);
    } finally {
      this.entrando = false;
      // El token ya se usó: para el próximo intento hace falta otro.
      this.captcha?.reiniciar();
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
    if (!this.sinConfirmar || this.reenviando) return;
    this.reenviando = true;
    try {
      await this.supabase.reenviarConfirmacion(this.sinConfirmar, this.captchaToken);
      this.captcha?.reiniciar();
      this.reenviado = true;
    } catch (e: any) {
      const toast = await this.toastCtrl.create({
        message: /rate|seconds/i.test(e?.message || '')
          ? 'Ya te lo mandamos hace poco. Esperá un minuto y probá de nuevo.'
          : 'No se pudo reenviar. Probá de nuevo.',
        duration: 3000, color: 'danger', position: 'top',
      });
      await toast.present();
    } finally {
      this.reenviando = false;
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
