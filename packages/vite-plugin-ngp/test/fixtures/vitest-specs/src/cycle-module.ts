// An NgModule in an import cycle: cycle-child.ts imports this file for its label, and this file
// imports cycle-child.ts for its declarations. Asked for from the child first, this module runs
// while the child's class doesn't exist yet.
import {NgModule} from '@angular/core';
import {CycleChild} from './cycle-child';

export const CYCLE_LABEL = 'in a cycle';

@NgModule({declarations: [CycleChild], exports: [CycleChild]})
export class CycleModule {}
