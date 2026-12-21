import {LocationStrategy, TrailingSlashPathLocationStrategy} from '@angular/common';
import {type ApplicationConfig, inject} from '@angular/core';
import {provideClientHydration, withEventReplay} from '@angular/platform-browser';
import {provideRouter, Router, withComponentInputBinding, withInMemoryScrolling, withNavigationErrorHandler} from '@angular/router';
import {routes} from './routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideRouter(
      routes,
      withComponentInputBinding(),
      withInMemoryScrolling({anchorScrolling: 'enabled', scrollPositionRestoration: 'top'}),
      // Each docs page is a chunk named after its content's hash, and every deploy replaces the
      // chunks. A tab opened before a deploy, which phones keep for days, then asks for a chunk
      // that's gone and the link does nothing. Load the page from the server instead. Not on the
      // first navigation, which a full load would only repeat.
      withNavigationErrorHandler((error) => {
        if (typeof window !== 'undefined' && inject(Router).navigated) {
          window.location.assign(inject(LocationStrategy).prepareExternalUrl(error.url));
        }
      }),
    ),
    provideClientHydration(withEventReplay()),
    // GitHub Pages serves each page from a folder and redirects /configuration to /configuration/.
    // Links that already end in the slash save crawlers that redirect, and match the canonical URLs.
    {provide: LocationStrategy, useClass: TrailingSlashPathLocationStrategy},
  ],
};
