import {Component, signal} from '@angular/core';

declare const BUILD_LABEL: string;

@Component({selector: 'app-root', template: '<h1>Hello, {{ title() }}</h1><p>{{ label }}</p>'})
export class App {
  protected readonly title = signal('convert-ng');
  protected readonly label = BUILD_LABEL;
}
