// Vitest's default style: the test functions are imported, and the plugin hands out wrapped ones.
import {beforeEach, describe, expect, it, test} from 'vitest';
import {type Api, zoneCases} from './zone-cases';

zoneCases({describe, it, test, beforeEach, expect} as unknown as Api);
