import { provideZoneChangeDetection } from '@angular/core';
import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';

import { AppModule } from './app/app.module';

// Desde Angular 21 el arranque es sin zone.js salvo que se pida. La app depende
// de él: sin esta línea las pantallas no se actualizan solas.
platformBrowserDynamic().bootstrapModule(AppModule, {
  applicationProviders: [provideZoneChangeDetection()],
})
  .catch(err => console.log(err));
