// The whole setup file of an app on the server platform.
import {setupTestBed} from '../../../../dist/testing/server.js';
import {GREETING} from './greeting';

setupTestBed({providers: [{provide: GREETING, useValue: 'from the setup file'}]});
