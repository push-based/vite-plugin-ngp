import {Component, InjectionToken, inject, input} from '@angular/core';

export const CURRENCY = new InjectionToken<string>('currency', {factory: () => '$'});

@Component({selector: 'ui-price', template: '{{ currency }}{{ (cents() / 100).toFixed(2) }}'})
export class Price {
  readonly cents = input(0);
  readonly currency = inject(CURRENCY);
}
