import {Component} from '@angular/core';
import {CardComponent, LegacyModule, ShoutPipe} from '@acme/widgets';
import {CardHostComponent} from '@acme/widgets/testing';

// Everything here comes from the built package in node_modules: the test copies it there.
@Component({
  selector: 'app-root',
  imports: [CardComponent, LegacyModule, ShoutPipe, CardHostComponent],
  template: `
    <lib-card [title]="title" [open]="true" (closed)="closed = true">{{ title | shout }}</lib-card>
    <lib-panel heading="from a module" />
    <lib-card-host />
  `,
})
export class App {
  title = 'consumer';
  closed = false;
}
