import {ChangeDetectionStrategy, Component} from '@angular/core';

/** Changes its text from a timer and after an `await`, the two things zone.js has to see. */
@Component({selector: 'app-clock', template: '{{ text }}', changeDetection: ChangeDetectionStrategy.Eager})
export class Clock {
  text = 'idle';

  later(): void {
    setTimeout(() => (this.text = 'timer'), 100);
  }

  async load(): Promise<void> {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 50));
    this.text = 'loaded';
  }
}
