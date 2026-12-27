import {Directive, input} from '@angular/core';

@Directive({selector: '[libHighlight]', host: {'[style.background]': 'libHighlight()'}})
export class HighlightDirective {
  readonly libHighlight = input('yellow');
}
