/**
 * `connect(signal)`: the client a signal holds, and the development check that a component starts
 * its queries on that client.
 */
import { type Client, createRequest } from '@urql/core';

declare const process: { env: { NODE_ENV?: string } };

/** A server request can make a signal of its own. Tracking it must not keep the request's client and cache alive. */
type SessionSignal = { peek(): Client | null };
const sessionSignals = new Set<WeakRef<SessionSignal>>();
let forgotten: FinalizationRegistry<WeakRef<SessionSignal>> | undefined;
const checkedClients = new WeakSet<Client>();
const clientNumbers = new WeakMap<Client, number>();
let clientCount = 0;

/** A `connect(signal)`'s signal: the development check compares components' clients with its value. */
export function registerSession(signal: SessionSignal): void {
  const ref = new WeakRef(signal);
  sessionSignals.add(ref);
  forgotten ??= new FinalizationRegistry((entry) => sessionSignals.delete(entry));
  forgotten.register(signal, ref);
}

/** The last client of a signal. Even after it is collected we must know the signal had a client before. */
const hydratedSessions = new WeakMap<SessionSignal, WeakRef<Client>>();

/**
 * In the browser, a `<Hydrate>` renders with this client: whether it is the value of a
 * `connect(signal)`'s signal that held another client when a `<Hydrate>` last rendered
 * with it (another account; a sign-out in between unmounted every boundary). Then it
 * replaced that client, and what the server rendered for that one is not its own.
 */
export function replacedInSession(client: Client): boolean {
  let replaced = false;
  for (const ref of sessionSignals) {
    const signal = ref.deref();
    if (!signal || signal.peek() !== client) continue;
    const last = hydratedSessions.get(signal);
    if (last?.deref() === client) continue;
    if (last) replaced = true;
    hydratedSessions.set(signal, new WeakRef(client));
  }
  return replaced;
}

const endpointOf = (client: Client): string => client.createRequestOperation('query', createRequest('{__typename}', {})).context.url;
/** A client as a warning names it: a number (in the order the check met them) and its endpoint. */
function nameOf(client: Client): string {
  let number = clientNumbers.get(client);
  if (number === undefined) clientNumbers.set(client, (number = ++clientCount));
  return `client #${number} (${endpointOf(client)})`;
}

/**
 * Warns, in development and once per client, when a component starts a query on a client
 * that is not the value of a `connect(signal)`'s signal but has its endpoint: a second
 * `new Client()` left in a Provider, while live queries follow the signal. Two
 * `connect(signal)`s on purpose (two endpoints) do not warn: a client of another endpoint
 * than every signal's is not one of theirs.
 */
export function checkSessionClient(client: Client, name: string): void {
  if (process.env.NODE_ENV === 'production' || !sessionSignals.size || checkedClients.has(client)) return;
  const current: Client[] = [];
  for (const ref of sessionSignals) {
    const other = ref.deref()?.peek();
    if (other === client) return;
    if (other) current.push(other);
  }
  if (!current.length) return;
  checkedClients.add(client);
  const endpoint = endpointOf(client);
  const theirs = current.find((each) => endpointOf(each) === endpoint);
  if (!theirs) return;
  console.warn(
    `tactiql: ${name} starts on ${nameOf(client)}, and the signal given to connect(signal) holds ${nameOf(theirs)} for the same ` +
      'endpoint: live queries follow the signal, and this component does not. Render the Provider with the signal\'s value ' +
      '(<Provider value={session.value}>, in a component that re-renders when it changes) instead of a client of its own.',
  );
}
