// Vitest's default style: the test functions are imported, and the plugin hands out patched ones.
import {beforeEach, describe, expect, it} from 'vitest';
import {type Api, zoneCases} from './zone-cases';

zoneCases({describe, it, beforeEach, expect} as unknown as Api);
