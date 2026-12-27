import {Component} from '@angular/core';
import {Price} from '@shop/ui';

/** Counts up a second after `add()`, which a spec can only wait for in fake time. */
@Component({
  selector: 'shop-cart',
  imports: [Price],
  template: '<ui-price [cents]="count * 250" />',
  styleUrl: './cart.css',
  styles: `
    $gap: 8px;
    :host {
      display: block;
      ui-price { margin: $gap; }
    }
  `,
})
export class Cart {
  count = 0;

  add(): void {
    setTimeout(() => this.count++, 1000);
  }
}
