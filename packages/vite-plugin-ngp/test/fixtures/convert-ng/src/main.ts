import {bootstrapApplication} from '@angular/platform-browser';
import {App} from './app/app';
import {environment} from './environments/environment';

document.documentElement.dataset['environment'] = environment.name;
bootstrapApplication(App).catch((error) => console.error(error));
