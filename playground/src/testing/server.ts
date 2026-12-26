// TestBed on the server platform: the specs run in Node on Domino, the DOM the server renders
// with. This import stays first, so Domino's globals (`Element`, `Node`, `Event`, ...) exist before
// anything else loads Angular.
import {setupTestBed} from '@push-based/vite-plugin-ngp/testing/server';

setupTestBed();
