import { ChangeDetectorRef } from '@angular/core';
import { fakeAsync, tick } from '@angular/core/testing';
import { FormBuilder } from '@angular/forms';
import { Router } from '@angular/router';
import { ToastController } from '@ionic/angular';
import { SupabaseService } from '../../../core/services/supabase.service';
import { CaptchaComponent } from '../../../shared/captcha/captcha.component';
import { LoginPage } from './login.page';

describe('LoginPage y la verificación de seguridad', () => {
  let pagina: LoginPage;
  let supabase: jasmine.SpyObj<SupabaseService>;
  let reiniciar: jasmine.Spy;

  beforeEach(() => {
    supabase = jasmine.createSpyObj<SupabaseService>('SupabaseService', ['signIn', 'getProfile']);
    supabase.getProfile.and.resolveTo(null);
    const router = jasmine.createSpyObj<Router>('Router', ['navigate']);
    const toast = jasmine.createSpyObj<ToastController>('ToastController', ['create']);
    const cambios = jasmine.createSpyObj<ChangeDetectorRef>('ChangeDetectorRef', ['detectChanges']);
    pagina = new LoginPage(new FormBuilder(), supabase, router, toast, cambios);
    pagina.loginForm.setValue({ email: 'chofer@example.com', password: 'Ejemplo123' });
    reiniciar = jasmine.createSpy('reiniciar');
    pagina.captcha = { fallo: false, reiniciar } as unknown as CaptchaComponent;
    pagina.ionViewDidEnter();
  });

  it('espera el token antes de enviar el login', fakeAsync(() => {
    void pagina.onLogin();
    tick(400);
    expect(supabase.signIn).not.toHaveBeenCalled();

    pagina.alToken('turnstile-1');
    tick(200);
    expect(supabase.signIn).toHaveBeenCalledOnceWith('chofer@example.com', 'Ejemplo123', 'turnstile-1');
    expect(reiniciar).toHaveBeenCalledTimes(1);
  }));

  it('muestra el error local si falla el widget y no envía credenciales', fakeAsync(() => {
    pagina.captcha = { fallo: true, reiniciar } as unknown as CaptchaComponent;
    void pagina.onLogin();
    tick();

    expect(pagina.errorLogin).toContain('verificación de seguridad');
    expect(pagina.entrando).toBeFalse();
    expect(supabase.signIn).not.toHaveBeenCalled();
    expect(reiniciar).not.toHaveBeenCalled();
  }));

  it('descarta el intento al salir y espera otro token al volver', fakeAsync(() => {
    void pagina.onLogin();
    pagina.ionViewWillLeave();
    pagina.alToken('token-de-la-vista-anterior');
    expect(pagina.captchaToken).toBeNull();
    pagina.ionViewDidEnter();
    pagina.alToken('token-de-la-vista-nueva');
    tick(200);

    expect(supabase.signIn).not.toHaveBeenCalled();
    void pagina.onLogin();
    tick();
    expect(supabase.signIn).toHaveBeenCalledOnceWith('chofer@example.com', 'Ejemplo123', 'token-de-la-vista-nueva');
  }));
});
