// `globals: true`: the test functions are Vitest's globals, which the plugin's setup file replaced.
import {type Api, zoneCases} from './zone-cases';

declare const describe: Api['describe'], it: Api['it'], test: Api['test'], beforeEach: Api['beforeEach'], expect: Api['expect'];

zoneCases({describe, it, test, beforeEach, expect});
