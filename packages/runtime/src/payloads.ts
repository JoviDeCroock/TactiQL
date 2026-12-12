/**
 * The payloads of a response in parts (`@defer`), as they come off the wire, before urql
 * merges them.
 *
 * urql (6.0.4) never reads `completed`: in graphql-js 17's format a part that fails as a
 * whole arrives as `completed: [{ id, errors }]`, so its errors are dropped and the response
 * ends without the part's fields and without an error. `inParts` wraps the `fetch` of an
 * operation with parts: each such entry is handed to urql as an `incremental` entry of the
 * same `id` with those errors and no data, which urql merges as it merges a part's errors
 * (by the `pending` path of that `id`). The rest of the body passes as it came.
 *
 * It also tells `onPayload` each payload, for the request log's parts (see testing.ts).
 */

/** One payload of a response in parts, as the server sent it (either format). */
export interface Payload {
  data?: unknown;
  errors?: readonly { message: string; path?: readonly (string | number)[] }[];
  hasNext?: boolean;
  /** graphql-js 17: the parts announced (`id`, `path`, `label`). */
  pending?: readonly { id: string; path: readonly (string | number)[]; label?: string }[];
  /** A part's data (or a list's items), by `id` (graphql-js 17) or by `path` and `label` (the older format). */
  incremental?: readonly { id?: string; path?: readonly (string | number)[]; label?: string; data?: unknown; items?: unknown; errors?: readonly unknown[] }[];
  /** graphql-js 17: the parts done, with the errors of one that failed as a whole. */
  completed?: readonly { id: string; errors?: readonly unknown[] }[];
  /** The older format: one part per payload, by `path` and `label`. */
  path?: readonly (string | number)[];
  label?: string;
  /** Not sent: told when the stream ended after a payload with `hasNext: true` (the connection was cut). */
  ended?: true;
  /**
   * Not sent: told for a result a server sent (see hydration.ts), which the client hands out
   * right after, from below its cache: its first part, what the rest brought since, or that it
   * ended. The response it is part of is one that this tab never requested.
   */
  sent?: true;
}

/**
 * `completed[].errors` as `incremental` entries of the same ids, which urql keeps; taken off
 * `completed`, so that a payload rewritten twice (a fetch wrapped again) brings them once.
 */
function withCompletedErrors(payload: Payload): Payload {
  const failed = payload.completed?.filter((entry) => entry.errors?.length);
  if (!failed?.length) return payload;
  return {
    ...payload,
    incremental: [...(payload.incremental ?? []), ...failed.map((entry) => ({ id: entry.id, errors: entry.errors }))],
    completed: payload.completed!.map((entry) => ({ id: entry.id })),
  };
}

/** Each JSON body of a stream of text, rewritten, between the delimiters the format uses. */
function rewriteStream(body: ReadableStream<Uint8Array>, delimiter: string, rewrite: (segment: string) => string, ended: () => void): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });
        let at: number;
        // A segment is passed on once the delimiter after it is in: as urql reads it.
        while ((at = buffer.indexOf(delimiter)) > -1) {
          controller.enqueue(encoder.encode(rewrite(buffer.slice(0, at)) + delimiter));
          buffer = buffer.slice(at + delimiter.length);
        }
      },
      flush(controller) {
        buffer += decoder.decode();
        if (buffer) controller.enqueue(encoder.encode(rewrite(buffer)));
        ended();
      },
    }),
  );
}

/** The JSON body of one multipart segment (headers, a blank line, the body), rewritten. */
function multipartSegment(segment: string, each: (payload: Payload) => Payload): string {
  const start = segment.indexOf('\r\n\r\n');
  if (start < 0) return segment;
  const text = segment.slice(start + 4);
  let payload: Payload;
  try {
    payload = JSON.parse(text) as Payload;
  } catch {
    return segment;
  }
  const rewritten = each(payload);
  return rewritten === payload ? segment : segment.slice(0, start + 4) + JSON.stringify(rewritten);
}

/** The `data:` line of one event-stream event, rewritten. */
function eventSegment(segment: string, each: (payload: Payload) => Payload): string {
  const match = /(^|\n)data: ?([^\n]+)/.exec(segment);
  if (!match) return segment;
  let payload: Payload;
  try {
    payload = JSON.parse(match[2]!) as Payload;
  } catch {
    return segment;
  }
  const rewritten = each(payload);
  if (rewritten === payload) return segment;
  const index = match.index + match[1]!.length;
  return segment.slice(0, index) + `data: ${JSON.stringify(rewritten)}` + segment.slice(index + match[0].length - match[1]!.length);
}

/**
 * A `fetch` that answers as `fetch` does, with the payloads of a response in parts told to
 * `onPayload` and their `completed[].errors` kept (see above). A response not in parts
 * (`application/json`) passes as it is, and is told nothing.
 */
export function inParts(fetch: typeof globalThis.fetch, onPayload: (payload: Payload) => void): typeof globalThis.fetch {
  return async (input, init) => {
    const response = await fetch(input, init);
    const type = response.headers.get('Content-Type') ?? '';
    // Whether the last payload said more comes: a stream that ends then was cut.
    let more = false;
    const each = (payload: Payload) => {
      if (payload.hasNext !== undefined) more = payload.hasNext;
      onPayload(payload);
      return withCompletedErrors(payload);
    };
    const ended = () => {
      if (more) onPayload({ ended: true });
      more = false;
    };
    let body: ReadableStream<Uint8Array> | undefined;
    if (/multipart\/mixed/i.test(type) && response.body) {
      const boundary = /boundary="?([^=";]+)"?/i.exec(type)?.[1] ?? '-';
      body = rewriteStream(response.body, `\r\n--${boundary}`, (segment) => {
        // The first segment starts with the boundary itself (no line break before it).
        const first = segment.startsWith(`--${boundary}`);
        const rest = first ? segment.slice(boundary.length + 2) : segment;
        const rewritten = multipartSegment(rest, each);
        return first ? `--${boundary}${rewritten}` : rewritten;
      }, ended);
    } else if (/text\/event-stream/i.test(type) && response.body) {
      body = rewriteStream(response.body, '\n\n', (segment) => eventSegment(segment, each), ended);
    }
    if (!body) return response;
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}
