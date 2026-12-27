import {bootstrapApplication, type BootstrapContext} from '@angular/platform-browser';
import {provideServerRendering, renderApplication} from '@angular/platform-server';
import {App} from './app';

const bootstrap = (context: BootstrapContext) => bootstrapApplication(App, {providers: [provideServerRendering()]}, context);

export default function render(url: string, document: string): Promise<string> {
  return renderApplication(bootstrap, {url, document});
}
