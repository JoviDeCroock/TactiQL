/**
 * Scripts the server's HTML pass streams: what client components fetched while a server rendered
 * them to HTML, as a later result's increment, and which client of the tab takes each script.
 */
import type { Client } from '@urql/core';
import { now } from '../clock.ts';
import { type Hydration, hydrations, type Increment, newer, onServer, type Restored, type SentRequest, type SentResult } from '../hydration.ts';
import { asSent, failsWhole } from './server.ts';
import { noteRefused, ownerOf, requestOf, requestOwners, startOf } from './restore.ts';
import { awaiting, restParts } from './rest.ts';

declare const process: { env: { NODE_ENV?: string } };

/*
 * Results client components fetched while a server rendered them to HTML (a query no
 * server component fetched): a framework that lets a component add HTML ahead of what it
 * streams (Next.js: `useServerInsertedHTML`) sends them in a script, so the browser's first
 * render reads them instead of asking again. The script adds them to a global list.
 */

/** What one script of inserted HTML holds. */
interface Streamed {
  tab: string;
  sentAt: number;
  /** The server's request whose HTML sent it. */
  request?: SentRequest;
  /** The session it was rendered for (`connect({ session })`). */
  session?: string;
  /** When the script ran, by the browser's clock. */
  arrived: number;
  results: Record<string, SentResult | Increment | undefined>;
}

const STREAMED = Symbol.for('tactiql.streamed');

/** The lists whose `push` hands the rest of first parts on (see `restParts`). */
const watchedLists = new WeakSet<Streamed[]>();

function streamedList(): Streamed[] {
  const list = ((globalThis as { [STREAMED]?: Streamed[] })[STREAMED] ??= []);
  if (!onServer() && !watchedLists.has(list)) {
    watchedLists.add(list);
    // Each script pushes what it sends: the rest of a first part reaches its operation then,
    // before the HTML of its part (the script comes first).
    list.push = (...entries: Streamed[]) => {
      const length = Array.prototype.push.apply(list, entries);
      for (const ref of [...awaiting]) {
        const hydration = ref.deref();
        if (hydration) restParts(hydration);
        else awaiting.delete(ref);
      }
      return length;
    };
  }
  return list;
}

/**
 * Scripts some client of their tab took as its own, and which (see `claimStreamed`): the
 * first of the tab's clients named for it; only it (and the clients it shares with) takes
 * their results, whichever client asks later.
 */
const claimedStreams = new WeakMap<object, Hydration>();

/**
 * What the server's HTML pass streamed was fetched for the client the page was rendered
 * for. A script whose session (`connect({ session })`) names this client's is its own. Else
 * a script of a server request some client took (a payload of it, or an earlier script) is
 * that client's, whenever it arrives (a late Suspense chunk). One nobody took yet goes to
 * the first of the tab's clients named for it after it arrived, unless that client became
 * the page's after another one (`successor`): scripts are the document's first HTML
 * stream, rendered for the page's first client, never for one that came after.
 */
export function claimStreamed(hydration: Hydration): void {
  if (onServer() || !hydration.tabs.size) return;
  for (const entry of streamedList()) {
    if (claimedStreams.has(entry) || !hydration.tabs.has(entry.tab)) continue;
    const request = requestOf(entry.tab, entry.request);
    if (entry.session !== undefined && hydration.session !== undefined) {
      if (entry.session !== hydration.session) continue;
    } else {
      const owner = request === undefined ? undefined : requestOwners.get(request);
      const taker = owner === undefined ? undefined : ownerOf(owner);
      if (owner !== undefined ? taker !== hydration && !(taker && sharesWith(hydration, taker)) : hydration.successor) continue;
    }
    claimedStreams.set(entry, hydration);
    if (request !== undefined && !ownerOf(requestOwners.get(request) ?? null)) requestOwners.set(request, new WeakRef(hydration));
  }
}

/**
 * Whether two clients take from each other's scripts: neither became the page's after another
 * one (two Providers of the page's first render, or companions). Each result goes to the
 * first of them that reads its key.
 */
const sharesWith = (hydration: Hydration, other: Hydration): boolean =>
  hydration.companions.has(other) || (!hydration.successor && !other.successor);

/** The scripts whose results this client takes: its own, and those of a client it shares with. */
function ownStreamed(hydration: Hydration): Streamed[] {
  if (onServer() || !hydration.tabs.size) return [];
  claimStreamed(hydration);
  return streamedList().filter((entry) => {
    const taker = claimedStreams.get(entry);
    if (taker === hydration) return true;
    return !!taker && hydration.tabs.has(entry.tab) && sharesWith(hydration, taker);
  });
}

/** Development: a script of the tab holds a result for this key that is not this client's (see `noteRefused`). */
export function noteRefusedStreamed(hydration: Hydration, key: number): void {
  if (process.env.NODE_ENV === 'production' || hydration.noted) return;
  const own = ownStreamed(hydration);
  const refused = streamedList().find((entry) => entry.results[key] && hydration.tabs.has(entry.tab) && !own.includes(entry));
  if (!refused) return;
  noteRefused(hydration, refused.session !== undefined && hydration.session !== undefined
    ? 'what the HTML pass streamed names another session (connect({ session }))'
    : 'what the HTML pass streamed was rendered for the page\'s client before it changed (another account, a sign-out)');
}

/** Whether a script holds a result of the key for this client: one whole, or the next of the response its readers hold. */
export function hasStreamed(hydration: Hydration, key: number): boolean {
  return ownStreamed(hydration).some((entry) => entry.results[key] && (!('from' in entry.results[key]) || hydration.delivered.has(key)));
}

/**
 * What the scripts this client takes brought for the key, in the order they ran, on top of
 * `base` (what it holds of the response): the newest whole result, with each increment of it
 * after it applied (see `applied`). Each it takes is taken from the page's list; an increment of
 * a response it does not hold is left there. Undefined when nothing is newer than `base`.
 */
export function takeStreamed(hydration: Hydration, key: number, base?: Restored): Restored | undefined {
  const entries = ownStreamed(hydration);
  if (!entries.length) return undefined;
  // Every script of a request that arrived tells when it started (the earliest counts).
  const starts = entries.map((entry) => startOf(hydration, entry.request, entry.sentAt, entry.arrived, entry.results));
  let found = base;
  entries.forEach((entry, index) => {
    const result = entry.results[key];
    if (!result) return;
    if ('from' in result) {
      // An increment of a response this client does not hold stays for the client that does (a
      // client of the tab that shares its scripts, see `sharesWith`): one whose page is gone, its
      // own rest never come, takes nothing of the next page's.
      const grown = found && applied(found, result, entry.request?.id, entry.sentAt);
      if (!grown) return;
      delete entry.results[key];
      found = grown;
      return;
    }
    delete entry.results[key];
    const fetched: Restored = { result, at: entry.request ? hydration.starts.get(entry.request.id)! : starts[index]!, request: entry.request?.id, fetchedAt: result.at };
    if (!found || newer(fetched, found)) found = fetched;
  });
  return found === base ? undefined : found;
}

/** What data gained, as `[path, value]` pairs: each value set at its path (see `diff`). */
export type Patch = [readonly (string | number)[], unknown][];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Adds to `out` what makes `before` into `after`: a key `after` has and `before` lacks, or a
 * value that changed, set at its path; objects and lists of the same length are followed into.
 * False when the root itself changed (nothing to set it at).
 */
function diff(before: unknown, after: unknown, path: (string | number)[], out: Patch): boolean {
  if (isRecord(before) && isRecord(after) && Object.keys(before).every((key) => key in after)) {
    for (const key of Object.keys(after)) {
      if (!(key in before)) out.push([[...path, key], after[key]]);
      else if (!diff(before[key], after[key], [...path, key], out)) return false;
    }
    return true;
  }
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    return after.every((item, index) => diff(before[index], item, [...path, index], out));
  }
  if (before === after || (typeof before === 'object' && before !== null && JSON.stringify(before) === JSON.stringify(after))) return true;
  if (!path.length) return false;
  out.push([path, after]);
  return true;
}

/**
 * The script's entry for a later result of the response `last` was of: its numbers and state,
 * what its data gained since `last` (`patch`) and the errors it added. Undefined when it is
 * another response, or not one `last` grows into (the browser is sent it whole).
 */
function increment(last: SentResult, next: SentResult): Increment | undefined {
  if (last.r === undefined || last.r !== next.r || next.n! <= last.n! || last.data === undefined || next.data === undefined) return undefined;
  const patch: Patch = [];
  if (!diff(JSON.parse(last.data), JSON.parse(next.data), [], patch)) return undefined;
  const before = (last.error?.graphQLErrors ?? []).map((each) => JSON.stringify(each));
  const after = next.error?.graphQLErrors ?? [];
  if (!before.every((each, index) => index < after.length && JSON.stringify(after[index]) === each)) return undefined;
  const added = after.slice(before.length);
  const { data: _, error: __, hasNext: ___, at: ____, ...rest } = next;
  const error = added.length || next.error?.networkError ? { graphQLErrors: added, ...(next.error?.networkError ? { networkError: next.error.networkError } : {}) } : undefined;
  return { ...rest, from: last.n!, patch, ...(error ? { error } : {}) };
}

/**
 * In the browser, a response a server sent as far as `base` has it, with an increment of it
 * applied (see `increment`): one that starts at or before what `base` has, and brings more.
 * Undefined when it does not apply (another response, one that starts later, or what it has).
 */
function applied(base: Restored, more: Increment, request: string | undefined, sentAt: number): Restored | undefined {
  const held = base.result;
  if (base.request !== request || held.r === undefined || held.r !== more.r || more.from > held.n! || more.n! <= held.n! || held.data === undefined) return undefined;
  const data = JSON.parse(held.data) as unknown;
  try {
    for (const [path, value] of more.patch) {
      let target = data as Record<string | number, unknown>;
      for (const step of path.slice(0, -1)) target = target[step] as Record<string | number, unknown>;
      target[path[path.length - 1]!] = value;
    }
  } catch {
    return undefined;
  }
  // Errors the increment adds that the base has not (an increment from before what it holds repeats some).
  const known = new Set((held.error?.graphQLErrors ?? []).map((each) => JSON.stringify(each)));
  const graphQLErrors = [...(held.error?.graphQLErrors ?? []), ...(more.error?.graphQLErrors ?? []).filter((each) => !known.has(JSON.stringify(each)))];
  const networkError = more.error?.networkError ?? held.error?.networkError;
  const { from: _, patch: __, error: ___, ...numbers } = more;
  const result: SentResult = { ...numbers, at: sentAt, data: JSON.stringify(data), ...(more.state === 'open' ? { hasNext: true } : {}), ...(graphQLErrors.length || networkError ? { error: { graphQLErrors, ...(networkError ? { networkError } : {}) } } : {}) };
  return { ...base, result, fetchedAt: sentAt };
}

/** Characters that would end or change a script element, as JSON escapes them. */
const UNSAFE: Record<string, string> = { '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\u2028': '\\u2028', '\u2029': '\\u2029' };

const warnedShared = new WeakSet<Client>();

/**
 * A server render streams what this client fetches (see `streamedScript`); whether it may.
 * A client more than one render streams from (made once for the server, at module level)
 * holds what each of them fetched, and nothing tells which render fetched what: it streams
 * nothing from then on, so no page sends another request's data. The browser asks again.
 */
export function openStream(client: Client): boolean {
  const hydration = hydrations.get(client);
  if (!hydration) return false;
  hydration.renders++;
  if (hydration.renders > 1 && !warnedShared.has(client)) {
    warnedShared.add(client);
    console.warn(
      'tactiql: the client under <Hydrate> serves more than one server render (it was made once, at module level), so what client ' +
        'components fetch is not sent in the HTML (the browser asks again): another request\'s data must not reach this page. ' +
        'Make the client per request, e.g. const [client] = useState(() => connect({ url }).client) in the component with the Provider.',
    );
  }
  return true;
}

/**
 * The script that sends what a server's client fetched since the last one (results of
 * queries client components ran, which no `<Hydrate>` sent), named for the browser's tab
 * client `tab` (by default the one the client is), or undefined when there is nothing new.
 * Failed results are left out (the browser asks again), except for the errors of parts.
 * A first part (`stream: true`) goes in the script of the flush it arrived before, the rest
 * in the script ahead of the HTML it is rendered in.
 */
export function streamedScript(client: Client, tab?: string): string | undefined {
  const hydration = hydrations.get(client);
  // A client shared on purpose serves other requests too: what this render fetched cannot be told from theirs.
  if (!hydration || hydration.renders > 1 || hydration.shared) return undefined;
  const name = tab ?? hydration.tabs.values().next().value;
  if (name === undefined) return undefined;
  const results: Record<string, SentResult | Increment> = {};
  let any = false;
  for (const [key, fetched] of hydration.fetched) {
    const last = hydration.streamed.get(key);
    if (last === fetched) continue;
    const result = asSent(fetched);
    if (failsWhole(result)) continue;
    hydration.streamed.set(key, fetched);
    // After the response's first script, what it gained since (finding: a part per row of a
    // list would send the whole result again with each part).
    results[key] = (last && increment(asSent(last), result)) ?? result;
    any = true;
  }
  if (!any) return undefined;
  const json = JSON.stringify({ tab: name, sentAt: now(), request: hydration.request, ...(hydration.session !== undefined ? { session: hydration.session } : {}), results }).replace(/[<>&\u2028\u2029]/g, (character) => UNSAFE[character]!);
  // Once it ran, its element leaves the document: the results live in the list only, where a
  // client takes them (and deletes them), and the page's text never holds a visitor's data
  // after a sign-out without a full load.
  return `(globalThis[Symbol.for("tactiql.streamed")]??=[]).push(Object.assign(${json},{arrived:Date.now()}));var s=document.currentScript;s&&s.remove()`;
}
