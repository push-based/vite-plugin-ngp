import { Component } from '@angular/core';
import { Ui } from '@ngp-app/ui';

@Component({
  selector: 'app-home',
  imports: [Ui],
  template: `<p>
      This page is <code>apps/web/src/app/home.ts</code>, the one route in <code>app.routes.ts</code>.
    </p>
    <lib-ui />`,
})
export class Home {}
