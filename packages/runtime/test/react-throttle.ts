/**
 * React's Suspense throttle, not waited for in tests (a setup file of the root config: every
 * test file gets it). React holds the commit that replaces a fallback until 300 ms after the
 * last fallback it showed, so that a page does not flicker. A test that shows a fallback and
 * then its content sat out that time: nearly all of what the React arms of the shared
 * scenarios took, six times the Preact ones.
 *
 * Here that one commit runs on the next task. React asks for it with the `setTimeout` it finds
 * when it loads, bound to `completeRootWhenReady`; every other timer runs as asked. Should
 * React rename the function, the tests take the 300 ms again and check the same.
 */
globalThis.setTimeout = new Proxy(globalThis.setTimeout, {
  apply(set, self, [run, delay, ...args]: Parameters<typeof setTimeout>) {
    return Reflect.apply(set, self, [run, run.name === 'bound completeRootWhenReady' ? 0 : delay, ...args]);
  },
});
