// Vitest's hooks as globals, as `globals: true` gives them (set before @tactiql/runtime/testing
// loads): mockLive() undoes itself after the test.
import { afterAll, afterEach } from 'vitest';
import { mockLiveCleanup } from './live-mock-cleanup.ts';

const before = Object.getOwnPropertyDescriptor(globalThis, 'afterEach');
Object.defineProperty(globalThis, 'afterEach', { configurable: true, writable: true, value: afterEach });
afterAll(() =>
  before ? Object.defineProperty(globalThis, 'afterEach', before) : Reflect.deleteProperty(globalThis, 'afterEach'),
);

mockLiveCleanup(await import('../src/testing.ts'));
