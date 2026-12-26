/**
 * Experiment for a server that accepts an ordered JSON array and answers in order.
 * Construct once per client with the exact non-streaming query texts that may wait for
 * one another. Keep the queue private to a request when rendering on the server.
 */
import { getOperationAST, parse, visit } from 'graphql';

interface Pending {
  body: string;
  signal: AbortSignal | null | undefined;
  resolve(response: Response): void;
  reject(reason: unknown): void;
}

export function batchQueries(send: typeof fetch, documents: readonly string[]): typeof fetch {
  const allowed = new Set(documents);
  for (const text of allowed) {
    const document = parse(text);
    if (getOperationAST(document)?.operation !== 'query') throw new Error('Expected a single query');
    visit(document, {
      Directive(node) {
        if (node.name.value === 'defer' || node.name.value === 'stream')
          throw new Error('Expected a one-part response');
      },
    });
  }

  const queues = new Map<string, Pending[]>();
  async function flush(url: string, init: RequestInit, pending: Pending[]) {
    const active = pending.filter((item) => {
      if (!item.signal?.aborted) return true;
      item.reject(item.signal.reason);
      return false;
    });
    if (!active.length) return;
    if (active.length === 1) {
      const item = active[0]!;
      try {
        item.resolve(await send(url, { ...init, body: item.body, signal: item.signal }));
      } catch (error) {
        item.reject(error);
      }
      return;
    }
    const controller = new AbortController();
    const cleanups = active.map((item) => {
      const cancel = () => {
        item.reject(item.signal?.reason);
        if (active.every((other) => other.signal?.aborted)) controller.abort();
      };
      item.signal?.addEventListener('abort', cancel, { once: true });
      return () => item.signal?.removeEventListener('abort', cancel);
    });
    try {
      const body = '[' + active.map((item) => item.body).join(',') + ']';
      const response = await send(url, { ...init, body, signal: controller.signal });
      if (!response.ok) throw new Error('Batch HTTP ' + response.status);
      const results: unknown = await response.json();
      if (
        !Array.isArray(results) ||
        results.length !== active.length ||
        !results.every(
          (value) => value && typeof value === 'object' && ('data' in value || Array.isArray(value.errors)),
        )
      ) {
        throw new Error('Expected one GraphQL result per query');
      }
      // A caller can cancel after dispatch. Its slot still belongs to it.
      active.forEach((item, index) => item.resolve(Response.json(results[index])));
    } catch (error) {
      for (const item of active) item.reject(error);
    } finally {
      cleanups.forEach((cleanup) => cleanup());
    }
  }

  return async (url, init) => {
    if (
      typeof url !== 'string' ||
      init?.method !== 'POST' ||
      typeof init.body !== 'string' ||
      Object.keys(init).some((key) => !['body', 'headers', 'method', 'signal', 'credentials'].includes(key))
    )
      return send(url, init);
    const headers = new Headers(init.headers);
    if (headers.get('content-type') !== 'application/json') return send(url, init);
    let operation;
    try {
      operation = JSON.parse(init.body);
    } catch {
      // Only a known JSON request can join a batch.
      return send(url, init);
    }
    if (!allowed.has(operation?.query) || operation.documentId || operation.extensions) return send(url, init);
    const body = init.body;
    const options = { method: 'POST', credentials: init.credentials, headers };
    const key = JSON.stringify([url, [...headers], init.credentials]);
    return new Promise<Response>((resolve, reject) => {
      let queue = queues.get(key);
      if (!queue) {
        const batch: Pending[] = [];
        queues.set(key, batch);
        queueMicrotask(() => {
          if (queues.get(key) === batch) queues.delete(key);
          void flush(url, options, batch);
        });
        queue = batch;
      }
      queue.push({ body, signal: init.signal, resolve, reject });
      if (queue.length === 4) queues.delete(key);
    });
  };
}
