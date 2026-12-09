// What Karma's bundle runs before the specs, in the same order: angular.json's test polyfills,
// then the Jasmine API on Vitest (bench-jasmine.mjs, from ../shared), then its test main. The
// polyfills load zone.js; zone.js/testing, which test.ts imports first thing, comes before the
// Jasmine layer, which says why.
import './src/polyfills';
import 'zone.js/testing';
import './bench-jasmine.mjs';
import './src/test';
