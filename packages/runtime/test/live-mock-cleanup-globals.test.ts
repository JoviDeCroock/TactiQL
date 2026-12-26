// A runner with a global `afterEach` and no `VITEST` (Jest): both are so before anything loads
// @tactiql/runtime/testing, live-mock-cleanup.ts too. mockLive() undoes itself after the test.
import { afterAll, afterEach } from 'vitest';

const before = Object.getOwnPropertyDescriptor(globalThis, 'afterEach');
Object.defineProperty(globalThis, 'afterEach', { configurable: true, writable: true, value: afterEach });
afterAll(() =>
  before ? Object.defineProperty(globalThis, 'afterEach', before) : Reflect.deleteProperty(globalThis, 'afterEach'),
);

const { VITEST } = process.env;
delete process.env.VITEST;
const testing = await import('../src/testing.ts');
process.env.VITEST = VITEST;
const { mockLiveCleanup } = await import('./live-mock-cleanup.ts');
mockLiveCleanup(testing);
