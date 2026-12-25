// `globals: true`: the test functions are the globals zone.js patched.
import {type Api, zoneCases} from './zone-cases';

declare const describe: Api['describe'], it: Api['it'], beforeEach: Api['beforeEach'], expect: Api['expect'];

zoneCases({describe, it, beforeEach, expect});
