import {provideZoneChangeDetection} from '@angular/core';
import {bootstrapApplication} from '@angular/platform-browser';
import {Cart} from './cart';

bootstrapApplication(Cart, {providers: [provideZoneChangeDetection()]}).catch((error) => console.error(error));
