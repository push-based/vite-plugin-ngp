// With assignment semantics, a subclass's Angular statics must still define their own property:
// TestBed gives an overridden parent an `ɵfac` getter with no setter, and assigning to it throws.
import {TestBed} from '@angular/core/testing';
import {expect, test} from 'vitest';
import {StaticsParent} from './statics-parent';

test('a subclass loaded after its parent was overridden defines its own statics', async () => {
  TestBed.overrideComponent(StaticsParent, {set: {template: '<p>overridden</p>'}});
  expect(TestBed.createComponent(StaticsParent).nativeElement.textContent).toBe('overridden');
  const {StaticsChild} = await import('./statics-child');
  const fixture = TestBed.createComponent(StaticsChild);
  fixture.detectChanges();
  expect(fixture.nativeElement.textContent).toBe('child');
});
