import {Component} from '@angular/core';
import {CardComponent, CounterService} from '@acme/widgets';

/** A host that renders a card, for specs. */
@Component({selector: 'lib-card-host', imports: [CardComponent], template: `<lib-card title="host" />`})
export class CardHostComponent {}

export function resetCounter(counter: CounterService): void {
  counter.count.set(0);
}
