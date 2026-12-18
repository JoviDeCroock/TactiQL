/**
 * The clients `mockClient()` made (see mock-client.ts): a test's, not a visitor's request. A
 * server render of one outside `hydrationStream()` (a component test with `renderToString`)
 * is not noted (see html-stream.ts). One set per process, whichever copy of this module
 * marks or reads it: the testing entry and the React entry may each load their own.
 */
const KEY = Symbol.for('tactiql.mockClients');

export const mockClients: WeakSet<object> = ((globalThis as { [KEY]?: WeakSet<object> })[KEY] ??= new WeakSet());
