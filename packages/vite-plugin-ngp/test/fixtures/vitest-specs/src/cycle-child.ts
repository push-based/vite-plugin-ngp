import {Component} from '@angular/core';
import {CYCLE_LABEL} from './cycle-module';

@Component({selector: 'app-cycle-child', standalone: false, template: '<p>{{ label }}</p>'})
export class CycleChild {
  readonly label = CYCLE_LABEL;
}
