// Replays responses recorded from the live API (`pnpm record` writes recordings.json), so
// the tests never touch the network. A request without a recording fails the test.

export type Recordings = Record<string, unknown>;

/** Recordings are found by operation name and variables, whatever the order of their keys. */
export function recordingKey(operationName: string, variables: Record<string, unknown> = {}): string {
  const sorted = (value: unknown): unknown =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sorted(item)]))
      : value;
  return `${operationName} ${JSON.stringify(sorted(variables))}`;
}

export interface Recorded {
  fetch: typeof fetch;
  /** The key of every request, in order. */
  requests: string[];
  /** Makes the next requests fail as if the network were down. */
  goOffline(count: number): void;
}

export function recordedFetch(recordings: Recordings): Recorded {
  const requests: string[] = [];
  let offline = 0;
  const replay = async (_url: unknown, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as { query: string; operationName?: string; variables?: Record<string, unknown> };
    const name = body.operationName ?? /^(?:query|mutation|subscription) (\w+)/m.exec(body.query)![1]!;
    const key = recordingKey(name, body.variables);
    requests.push(key);
    if (offline > 0) {
      offline--;
      throw new TypeError('Failed to fetch');
    }
    if (!(key in recordings)) throw new Error(`No recording for ${key}: add it to scripts/record.ts and run pnpm record`);
    return new Response(JSON.stringify(recordings[key]), { headers: { 'content-type': 'application/json' } });
  };
  return { fetch: replay as typeof fetch, requests, goOffline: (count) => void (offline = count) };
}
