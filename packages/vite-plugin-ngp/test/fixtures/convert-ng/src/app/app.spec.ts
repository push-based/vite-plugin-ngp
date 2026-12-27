import {TestBed} from '@angular/core/testing';
import {App} from './app';

// As `ng new` writes it: Vitest's globals, and no setup file in sight.
describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({imports: [App]}).compileComponents();
  });

  it('should render title', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('h1')?.textContent).toContain('Hello, convert-ng');
  });

  it('gets the build target\'s define', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('p')?.textContent).toBe('from angular.json');
  });

  it('runs without zone.js: the build target lists no polyfills, and zone.js is not installed', () => {
    expect('Zone' in globalThis).toBe(false);
  });
});
