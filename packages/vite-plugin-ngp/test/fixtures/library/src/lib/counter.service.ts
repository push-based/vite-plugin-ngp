import {Injectable, signal} from '@angular/core';

@Injectable({providedIn: 'root'})
export class CounterService {
  readonly count = signal(3);
}
