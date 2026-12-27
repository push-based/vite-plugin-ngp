import {Component, Input} from '@angular/core';

@Component({selector: 'lib-panel', standalone: false, templateUrl: './panel.component.html', styleUrl: './panel.component.scss'})
export class PanelComponent {
  @Input() heading = 'panel';
}
