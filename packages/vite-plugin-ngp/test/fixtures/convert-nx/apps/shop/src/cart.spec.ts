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

  it('compiles its inline styles as Sass, the build target\'s inlineStyleLanguage', () => {
    TestBed.createComponent(Cart).detectChanges();
    expect(document.head.textContent).toMatch(/ui-price\[[^\]]+\]\s*\{\s*margin:\s*8px/);
  });

  it('gets its stylesheet file, which Vitest empties unless the config says css: true', () => {
    TestBed.createComponent(Cart).detectChanges();
    expect(document.head.textContent).toContain('rgb(1, 2, 3)');
  });

  it('ran the setup file of nx.json', () => {
    expect((globalThis as {workspaceSetup?: boolean}).workspaceSetup).toBe(true);
  });
});
