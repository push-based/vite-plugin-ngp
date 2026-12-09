import {Component, ViewEncapsulation} from '@angular/core';

// Unscoped, and with no partial: its styles depend on nothing but this file.
@Component({
  selector: 'app-banner',
  template: `<p class="banner">Banner</p>`,
  styles: `
    $ink: #111827;
    .banner { color: $ink; }
  `,
  encapsulation: ViewEncapsulation.None,
})
export class Banner {}

@Component({
  selector: 'app-card',
  imports: [Banner],
  template: `
    <style>
      .plain { color: black; }
    </style>
    <app-banner />
    <p class="title">Card</p>
  `,
  styles: [
    `
      @use './theme';
      $gap: 4px;
      :host {
        display: block;
        .title { color: theme.$accent; padding: $gap * 2; }
      }
    `,
    `.footer { margin: 0; }`,
  ],
})
export class Card {}
