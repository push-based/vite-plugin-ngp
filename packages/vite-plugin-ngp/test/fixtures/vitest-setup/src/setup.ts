// The whole setup file of an app on the browser platform.
import {setupTestBed} from '../../../../dist/testing/index.js';
import {GREETING} from './greeting';

setupTestBed({providers: [{provide: GREETING, useValue: 'from the setup file'}]});
