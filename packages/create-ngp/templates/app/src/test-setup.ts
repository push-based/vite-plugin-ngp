// TestBed on the server platform: specs run in Node on Domino, the DOM Angular renders with on
// the server. This import stays first, so Domino's globals (`Element`, `Node`, `Event`, ...) exist
// before anything else loads Angular.
import { setupTestBed } from '@push-based/vite-plugin-ngp/testing/server';

// Starts TestBed once and resets it around every test.
setupTestBed();
