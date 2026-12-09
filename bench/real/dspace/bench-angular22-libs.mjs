// Two of DSpace's dependencies use Angular APIs that Angular 22 removed, and neither has a
// release without them. Both tools build against node_modules as this script leaves it, so the
// Angular CLI and the plugin compile and bundle the same library code.
//
// - @4science_ng-dynamic-forms/core and /ui-ng-bootstrap 19.1.0 (the latest) inject
//   ComponentFactoryResolver into their form-control container and resolve a factory from it
//   before ViewContainerRef.createComponent. Angular 22 removed ComponentFactoryResolver, so
//   webpack stops on the missing export, and the type declarations name a type that's gone.
//   createComponent takes the component class itself since Angular 13, which is what the
//   resolved factory wrapped, so the container now passes the class and injects the Injector in
//   the resolver's place. DSpace's own subclass stops injecting it too (see ../dspace.patch).
// - @kolkov/ngx-gallery 2.0.1 (the latest, built for Angular 13) extends HammerGestureConfig and
//   provides HAMMER_GESTURE_CONFIG, to turn off pinch and rotate gestures. Angular 22 removed
//   HammerJS support and both symbols with it. They become local stand-ins, so the module still
//   loads; Angular 22 wouldn't call a gesture config anyway.
//
// Usage, from the app's root: node bench-angular22-libs.mjs. A second run finds every file
// patched and changes nothing.

import * as fs from 'node:fs';
import * as path from 'node:path';

const PATCHES = {
  '@4science_ng-dynamic-forms/core/fesm2022/core.mjs': [
    ['{ token: i0.ComponentFactoryResolver }', '{ token: i0.Injector }', 'all'],
    ['{ type: i0.ComponentFactoryResolver }', '{ type: i0.Injector }', 'all'],
    ['this.componentFactoryResolver.resolveComponentFactory(componentType)', 'componentType'],
  ],
  '@4science_ng-dynamic-forms/core/lib/component/dynamic-form-control-container.component.d.ts': [
    ['ChangeDetectorRef, ComponentFactoryResolver, ComponentRef', 'ChangeDetectorRef, ComponentRef'],
    [': ComponentFactoryResolver', ': any', 'all'],
  ],
  '@4science_ng-dynamic-forms/ui-ng-bootstrap/fesm2022/ui-ng-bootstrap.mjs': [
    ['{ token: i0.ComponentFactoryResolver }', '{ token: i0.Injector }', 'all'],
    ['{ type: i0.ComponentFactoryResolver }', '{ type: i0.Injector }', 'all'],
  ],
  '@4science_ng-dynamic-forms/ui-ng-bootstrap/lib/dynamic-ng-bootstrap-form-control-container.component.d.ts': [
    ['ChangeDetectorRef, ComponentFactoryResolver, EventEmitter', 'ChangeDetectorRef, EventEmitter'],
    [': ComponentFactoryResolver', ': any', 'all'],
  ],
  ...Object.fromEntries(
    ['fesm2015', 'fesm2020'].map((dir) => [
      `@kolkov/ngx-gallery/${dir}/kolkov-ngx-gallery.mjs`,
      [
        [
          "import { HammerGestureConfig, HAMMER_GESTURE_CONFIG } from '@angular/platform-browser';",
          "class HammerGestureConfig {}\nconst HAMMER_GESTURE_CONFIG = new i0.InjectionToken('HammerGestureConfig');",
        ],
      ],
    ]),
  ),
  '@kolkov/ngx-gallery/lib/ngx-gallery.module.d.ts': [
    ["import { HammerGestureConfig } from '@angular/platform-browser';", 'declare class HammerGestureConfig {\n}'],
  ],
};

for (const [rel, edits] of Object.entries(PATCHES)) {
  const file = path.join('node_modules', rel);
  const original = fs.readFileSync(file, 'utf8');
  let text = original;
  for (const [find, replace, all] of edits) {
    if (text.includes(find)) text = all ? text.split(find).join(replace) : text.replace(find, replace);
    else if (!text.includes(replace)) throw new Error(`${file}: found neither the original nor the patched text for ${JSON.stringify(find)}`);
  }
  if (text !== original) {
    fs.writeFileSync(file, text);
    console.log(`patched ${file}`);
  }
}
