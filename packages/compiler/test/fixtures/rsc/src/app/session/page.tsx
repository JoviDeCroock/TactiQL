import { connect, type Client } from '../../graphql';

/** What a signal of @preact/signals is, as far as the check goes: value, peek and subscribe. */
interface ClientSignal {
  readonly value: Client | null;
  peek(): Client | null;
  subscribe(fn: (value: Client | null) => void): () => void;
}
declare const session: ClientSignal;

/** A browser session's api in a module the server runs: TACTIQL1186, with what a server does instead. */
// @ts-ignore: connect(signal) needs signals: true, which this fixture does not set; the check is the same.
export const api = connect(session);

export default function Page() {
  return <main />;
}
