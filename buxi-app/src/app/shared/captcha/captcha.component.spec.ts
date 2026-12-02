import { ElementRef, NgZone } from '@angular/core';
import { fakeAsync, flushMicrotasks } from '@angular/core/testing';
import { CaptchaComponent } from './captcha.component';

describe('CaptchaComponent', () => {
  it('dibuja el widget con la API cargada de forma asíncrona', fakeAsync(() => {
    const anterior = window.turnstile;
    const turnstile = {
      ready: jasmine.createSpy('ready').and.throwError('El script de Turnstile tiene async'),
      render: jasmine.createSpy('render').and.returnValue('captcha-1'),
      reset: jasmine.createSpy('reset'),
      remove: jasmine.createSpy('remove'),
    };
    window.turnstile = turnstile;

    const captcha = new CaptchaComponent(new NgZone({ enableLongStackTrace: false }));
    const contenedor = document.createElement('div');
    captcha.caja = new ElementRef(contenedor);
    try {
      captcha.ngAfterViewInit();
      flushMicrotasks();

      expect(turnstile.render).toHaveBeenCalledOnceWith(contenedor, jasmine.objectContaining({ action: 'acceso' }));
      expect(captcha.fallo).toBeFalse();
    } finally {
      captcha.ngOnDestroy();
      window.turnstile = anterior;
    }
  }));
});
