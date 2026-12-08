// ng-dynamic-component's own index.d.ts is an API Extractor rollup, which refers to the classes in
// each NgModule's declaration through namespaces it declares (`typeof i1.DynamicIoDirective`,
// with `declare namespace i1 { export { DynamicIoDirective } }`). ngp doesn't follow those, and an
// NgModule that imports DynamicModule then loses its whole compilation scope without an error:
// 265 of OpenProject's 305 NgModule components rendered with no child components or directives.
// The package also ships per-file declarations, with plain `import * as i1` namespaces, which ngp
// reads. tsconfig.ngp.json points the module at this file, which exports what the rollup does
// from those. The CLI and the code Vite runs still use the package as it is.
export * from './node_modules/ng-dynamic-component/lib/io';
export * from './node_modules/ng-dynamic-component/lib/component-injector';
export * from './node_modules/ng-dynamic-component/lib/component-outlet';
export * from './node_modules/ng-dynamic-component/lib/dynamic.module';
export * from './node_modules/ng-dynamic-component/lib/dynamic.component';
export * from './node_modules/ng-dynamic-component/lib/dynamic-io';
export * from './node_modules/ng-dynamic-component/lib/dynamic-attributes';
export * from './node_modules/ng-dynamic-component/lib/dynamic-directives';
export * from './node_modules/ng-dynamic-component/lib/reflect';
