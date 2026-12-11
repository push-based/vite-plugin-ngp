import {Component} from '@angular/core';
import {StaticsParent} from './statics-parent';

@Component({selector: 'app-statics-child', template: '<p>child</p>'})
export class StaticsChild extends StaticsParent {}
