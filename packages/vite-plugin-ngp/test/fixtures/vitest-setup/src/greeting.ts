import {InjectionToken} from '@angular/core';

/** Provided by the setup file, through `setupTestBed({providers})`. */
export const GREETING = new InjectionToken<string>('greeting');
