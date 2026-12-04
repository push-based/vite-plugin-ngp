import {ChangeDetectionStrategy, Component, ElementRef, Injectable, inject, input, signal, viewChildren} from '@angular/core';
import {copyCodeOnClick} from './copy-code';

/** The commands Creating an app documents, one per package manager. Keep them in step with its table. */
export const CREATE_COMMANDS = [
  {id: 'npm', label: 'npm', command: 'npm create @push-based/ngp@latest'},
  {id: 'pnpm', label: 'pnpm', command: 'pnpm create @push-based/ngp'},
  {id: 'yarn', label: 'Yarn', command: 'yarn create @push-based/ngp'},
  {id: 'bun', label: 'bun', command: 'bun create @push-based/ngp'},
  {id: 'vp', label: 'Vite+', command: 'vp create @push-based/ngp'},
] as const;

/** The package manager picked on this page, so every create command on it shows the same one. */
@Injectable({providedIn: 'root'})
export class PackageManagerChoice {
  readonly index = signal(0);
}

/**
 * The create-ngp command with a tab per package manager and a copy button. npm is selected in the
 * prerendered HTML, so the page reads right before it hydrates.
 */
@Component({
  selector: 'app-create-command',
  template: `
    <div class="create-command" (click)="copy($event)">
      <div class="create-command__tabs" role="tablist" aria-label="Package manager">
        @for (pm of commands; track pm.id; let i = $index) {
          <button
            #tab
            type="button"
            role="tab"
            class="create-command__tab"
            [id]="name() + '-tab-' + pm.id"
            [attr.aria-controls]="name() + '-panel-' + pm.id"
            [attr.aria-selected]="i === choice.index()"
            [attr.tabindex]="i === choice.index() ? 0 : -1"
            (click)="choice.index.set(i)"
            (keydown)="move($event, i)">
            {{ pm.label }}
          </button>
        }
      </div>
      @for (pm of commands; track pm.id; let i = $index) {
        <div
          class="code create-command__panel"
          role="tabpanel"
          [id]="name() + '-panel-' + pm.id"
          [attr.aria-labelledby]="name() + '-tab-' + pm.id"
          [hidden]="i !== choice.index()">
          <pre><code>{{ pm.command }}</code></pre>
          <button type="button" class="code__copy" data-copy [attr.aria-label]="'Copy the ' + pm.label + ' command'">Copy</button>
        </div>
      }
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CreateCommand {
  /** Prefixes the tab and panel ids, so two commands on one page don't share any. */
  readonly name = input.required<string>();

  protected readonly commands = CREATE_COMMANDS;
  protected readonly choice = inject(PackageManagerChoice);
  private readonly tabs = viewChildren<ElementRef<HTMLButtonElement>>('tab');

  protected copy(event: MouseEvent): void {
    copyCodeOnClick(event);
  }

  /** Arrow keys, Home and End move between tabs and select the one they land on. */
  protected move(event: KeyboardEvent, from: number): void {
    const last = this.commands.length - 1;
    const to = {
      ArrowRight: from === last ? 0 : from + 1,
      ArrowLeft: from === 0 ? last : from - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (to === undefined) {
      return;
    }
    event.preventDefault();
    this.choice.index.set(to);
    this.tabs()[to]?.nativeElement.focus();
  }
}
