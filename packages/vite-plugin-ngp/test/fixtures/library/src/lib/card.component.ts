import {Component, inject, input, output} from '@angular/core';
import {NgClass} from '@angular/common';
import {HighlightDirective} from './highlight.directive';
import {ShoutPipe} from './shout.pipe';
import type {CardModel} from './card.model';
import {CounterService} from './counter.service';

@Component({
  selector: 'lib-card',
  imports: [NgClass, HighlightDirective, ShoutPipe],
  template: `
    <section [ngClass]="{open: open()}">
      <h2 libHighlight="pink">{{ title() | shout }}</h2>
      @if (open()) {
        <p>count {{ counter.count() }}</p>
      }
      <button (click)="closed.emit()">close</button>
      <ng-content />
    </section>
  `,
  styles: `section { border: 1px solid; }`,
})
export class CardComponent {
  readonly title = input.required<string>();
  readonly open = input(true);
  readonly closed = output<void>();
  protected readonly counter = inject(CounterService);

  /** The card's inputs as one value. */
  model(): CardModel {
    return {title: this.title(), open: this.open()};
  }
}
