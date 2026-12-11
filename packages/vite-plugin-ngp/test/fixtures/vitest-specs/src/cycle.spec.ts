// The child first, so its NgModule's file runs in the middle of the cycle. Under JIT, TestBed read
// the NgModule's scope only when it compiled the host; test.jitCompat keeps that order.
import {CycleChild} from './cycle-child';
import {CycleModule} from './cycle-module';
import {Component} from '@angular/core';
import {TestBed} from '@angular/core/testing';
import {expect, test} from 'vitest';

@Component({selector: 'app-cycle-host', template: ''})
class Host {}

test('an overridden host sees the declarations of an NgModule in an import cycle', () => {
  TestBed.overrideComponent(Host, {set: {imports: [CycleModule], template: '<app-cycle-child />'}});
  const fixture = TestBed.createComponent(Host);
  fixture.detectChanges();
  expect(CycleChild).toBeDefined();
  expect(fixture.nativeElement.textContent).toBe('in a cycle');
});
