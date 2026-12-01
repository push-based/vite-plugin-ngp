import {LocationStrategy, TrailingSlashPathLocationStrategy} from '@angular/common';
import type {ApplicationConfig} from '@angular/core';
import {provideClientHydration, withEventReplay} from '@angular/platform-browser';
import {provideRouter, withComponentInputBinding, withInMemoryScrolling} from '@angular/router';
import {routes} from './routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideRouter(
      routes,
      withComponentInputBinding(),
      withInMemoryScrolling({anchorScrolling: 'enabled', scrollPositionRestoration: 'top'}),
    ),
    provideClientHydration(withEventReplay()),
    // GitHub Pages serves each page from a folder and redirects /configuration to /configuration/.
    // Links that already end in the slash save crawlers that redirect, and match the canonical URLs.
    {provide: LocationStrategy, useClass: TrailingSlashPathLocationStrategy},
  ],
};
