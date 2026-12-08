// What Karma's bundle runs before the specs, in the same order: angular.json's test polyfills
// (zone.js, zone.js/testing, src/polyfills.ts), then the Jasmine API on Vitest (bench-jasmine.mjs,
// from ../shared), then its test main. Plus the global stylesheet, which the test build injects
// into Karma's page too.
import 'zone.js';
import 'zone.js/testing';
import './src/polyfills';
import './bench-jasmine.mjs';
import './src/test';
import './src/styles.scss';
