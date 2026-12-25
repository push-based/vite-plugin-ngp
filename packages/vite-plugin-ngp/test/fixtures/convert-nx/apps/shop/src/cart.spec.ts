import {TestBed, fakeAsync, tick} from '@angular/core/testing';
import {Cart} from './cart';

// Each test passes only with something the old targets said: zone.js and Sass from the build
// target, the path alias from tsconfig.base.json, and the setup file from nx.json.
describe('Cart', () => {
  it('counts in fake time, which needs zone.js from the build target', fakeAsync(() => {
    const fixture = TestBed.createComponent(Cart);
    fixture.componentInstance.add();
    tick(1000);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('2.50');
  }));

  it('compiles its inline styles as Sass', () => {
    const fixture = TestBed.createComponent(Cart);
    fixture.detectChanges();
    expect(getComputedStyle(fixture.nativeElement).display).toBe('block');
  });

  it('ran the setup file of nx.json', () => {
    expect((globalThis as {workspaceSetup?: boolean}).workspaceSetup).toBe(true);
  });
});
