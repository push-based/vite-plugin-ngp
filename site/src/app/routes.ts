import type {Routes} from '@angular/router';
import {DOCS} from './docs';
import {DocPage} from './pages/doc-page';
import {DocsLayout} from './pages/docs-layout';
import {Home} from './pages/home';
import {NotFound} from './pages/not-found';

export const routes: Routes = [
  {path: '', component: Home, pathMatch: 'full'},
  {
    // One layout for every docs page, so the sidebar stays put while the page beside it changes.
    path: '',
    component: DocsLayout,
    children: DOCS.map((entry) => ({
      path: entry.path,
      component: DocPage,
      resolve: {doc: entry.load},
    })),
  },
  {path: '**', component: NotFound},
];
