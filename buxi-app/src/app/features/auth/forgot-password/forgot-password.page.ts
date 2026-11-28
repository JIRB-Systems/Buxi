import { Component, ViewChild } from '@angular/core';
import { FormBuilder, FormGroup, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { LoadingController, ToastController } from '@ionic/angular';
import { SupabaseService } from '../../../core/services/supabase.service';
import { CaptchaComponent } from '../../../shared/captcha/captcha.component';
import { esErrorDeCaptcha, MENSAJE_CAPTCHA } from '../../../shared/captcha/error-captcha';
import { environment } from '../../../../environments/environment';

@Component({
  selector: 'app-forgot-password',
  templateUrl: './forgot-password.page.html',
  styleUrls: ['./forgot-password.page.scss'],
  standalone: false,
})
export class ForgotPasswordPage {
  forgotForm: FormGroup;
  emailSent = false;
  @ViewChild(CaptchaComponent) captcha?: CaptchaComponent;
  captchaToken: string | null = null;
  private readonly conCaptcha = !!environment.turnstileSiteKey;

  constructor(
    private fb: FormBuilder,
    private supabase: SupabaseService,
    private router: Router,
    private loadingCtrl: LoadingController,
    private toastCtrl: ToastController,
  ) {
    this.forgotForm = this.fb.group({
      email: ['', [Validators.required, Validators.email]],
    });
  }

  async onSubmit() {
    if (this.forgotForm.invalid) {
      this.forgotForm.markAllAsTouched();
      return;
    }

    if (this.conCaptcha && !this.captchaToken && !this.captcha?.fallo) {
      const toast = await this.toastCtrl.create({
        message: 'Falta la verificación de seguridad: si aparece la casilla de Cloudflare, marcala y probá de nuevo.',
        duration: 3000, color: 'warning', position: 'top',
      });
      await toast.present();
      return;
    }

    const loading = await this.loadingCtrl.create({ message: 'Enviando enlace...' });
    await loading.present();

    try {
      await this.supabase.resetPassword(this.forgotForm.value.email, this.captchaToken);
      this.emailSent = true;
    } catch (error: any) {
      const toast = await this.toastCtrl.create({
        message: esErrorDeCaptcha(error) ? MENSAJE_CAPTCHA : 'Error al enviar el enlace. Intentá de nuevo.',
        duration: 3000,
        color: 'danger',
        position: 'top',
      });
      await toast.present();
    } finally {
      await loading.dismiss();
      this.captcha?.reiniciar();
    }
  }

  backToLogin() {
    this.router.navigate(['/auth/login'], { replaceUrl: true });
  }
}
