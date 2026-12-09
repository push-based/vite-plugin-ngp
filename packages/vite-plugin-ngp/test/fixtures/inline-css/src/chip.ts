import {Component} from '@angular/core';

// Plain CSS that only a CSS pipeline can finish: an `@import` of a file next to the component, and
// `size`, which the test's PostCSS plugin writes out as `width` and `height`.
@Component({
  selector: 'app-chip',
  template: `<span class="chip">Chip</span>`,
  styles: `
    @import './base.css';
    .chip { color: #0ea5e9; size: 2rem; }
  `,
})
export class Chip {}
