/** A happy-dom window as the globals. react-dom decides whether it can use the DOM when it loads: import this before it. */
import { Window } from 'happy-dom';

export const window = new Window({ url: 'http://localhost/' });
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event'] as const) {
  Object.defineProperty(globalThis, key, {
    value: key === 'window' ? window : window[key],
    configurable: true,
    writable: true,
  });
}
