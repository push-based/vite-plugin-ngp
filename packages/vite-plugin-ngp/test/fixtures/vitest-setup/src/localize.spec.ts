import {Component} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {describe, expect, it} from 'vitest';

@Component({selector: 'app-hello', template: '<p i18n>Hello</p>'})
class Hello {}

describe('a component with i18n text', () => {
  it('finds $localize', () => {
    const fixture = TestBed.createComponent(Hello);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toBe('Hello');
  });
});
