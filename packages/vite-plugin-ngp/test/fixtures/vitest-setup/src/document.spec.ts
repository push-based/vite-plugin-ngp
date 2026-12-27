// A second spec file, for runs where several files share one worker (`isolate: false`).
import {TestBed} from '@angular/core/testing';
import {describe, expect, it} from 'vitest';
import {Clock} from './clock';

describe('a second spec file', () => {
  it('has TestBed, and its own cleanup hooks', () => {
    TestBed.configureTestingModule({});
    expect(TestBed.createComponent(Clock).nativeElement.textContent).toBe('');
  });

  it('starts on a fresh TestBed too', () => {
    TestBed.configureTestingModule({});
    const fixture = TestBed.createComponent(Clock);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toBe('idle');
  });

  it('attaches the component to the document of this file', () => {
    if (typeof document !== 'undefined') {
      expect(document.body.contains(TestBed.createComponent(Clock).nativeElement)).toBe(true);
    }
  });
});
