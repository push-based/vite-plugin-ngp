import {NgModule} from '@angular/core';
import {CardComponent} from './card.component';
import {PanelComponent} from './panel.component';

@NgModule({declarations: [PanelComponent], imports: [CardComponent], exports: [PanelComponent]})
export class LegacyModule {}
