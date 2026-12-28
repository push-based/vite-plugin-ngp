import {TestBed} from '@angular/core/testing';
import {Price} from './price';

describe('Price', () => {
  it('gets the providers of the old target\'s providersFile', () => {
    const fixture = TestBed.createComponent(Price);
    fixture.componentRef.setInput('cents', 1999);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toBe('€19.99');
  });

  it('compiles its styles as Sass with the load path of ng-package.json', () => {
    TestBed.createComponent(Price).detectChanges();
    expect(document.head.textContent).toMatch(/font-weight:\s*700/);
  });

  it('runs without zone.js, as its target said with an empty polyfills list', () => {
    expect('Zone' in globalThis).toBe(false);
  });
});
