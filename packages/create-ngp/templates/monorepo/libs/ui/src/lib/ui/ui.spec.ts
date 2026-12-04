import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { Ui } from './ui';

describe('Ui', () => {
  it('should create', async () => {
    TestBed.configureTestingModule({ imports: [Ui] });
    const fixture = TestBed.createComponent(Ui);
    await fixture.whenStable();

    expect(fixture.componentInstance).toBeTruthy();
  });
});
