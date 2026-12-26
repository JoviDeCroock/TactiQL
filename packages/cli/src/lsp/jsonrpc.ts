/**
 * JSON-RPC 2.0 over a stream, as the language server protocol frames it: each message is a
 * `Content-Length: <bytes>` header, an empty line, and that many bytes of UTF-8 JSON.
 */
import type { Readable, Writable } from 'node:stream';

export type Id = number | string;

export interface RequestMessage {
  jsonrpc: '2.0';
  id: Id;
  method: string;
  params?: unknown;
}

export interface NotificationMessage {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

export interface ResponseMessage {
  jsonrpc: '2.0';
  id: Id | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export type Message = RequestMessage | NotificationMessage | ResponseMessage;

export const ErrorCodes = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  ServerNotInitialized: -32002,
  /** A request the client cancelled (`$/cancelRequest`), or the server replaced with a newer one, before it ran. */
  RequestCancelled: -32800,
} as const;

const UNREADABLE = Symbol('not JSON');
const SEPARATOR = Buffer.from('\r\n\r\n');

/** Reads messages from `input` in order, and writes them to `output`. */
export class Connection {
  private buffer: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private readonly output: Writable;

  constructor(input: Readable, output: Writable, onMessage: (message: Message) => void, onClose: () => void) {
    this.output = output;
    input.on('data', (chunk: Buffer) => {
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
      for (let message = this.take(); message !== undefined; message = this.take()) {
        if (message === UNREADABLE) this.send({ jsonrpc: '2.0', id: null, error: { code: ErrorCodes.ParseError, message: 'The message is not JSON.' } });
        else if (typeof message !== 'object' || message === null || Array.isArray(message)) this.send({ jsonrpc: '2.0', id: null, error: { code: ErrorCodes.InvalidRequest, message: 'The message is not an object.' } });
        else onMessage(message);
      }
    });
    input.on('end', onClose);
    input.on('close', onClose);
  }

  /** The next whole message in the buffer (`UNREADABLE`: one that is not JSON), or undefined when it has not all arrived. */
  private take(): Message | null | typeof UNREADABLE | undefined {
    const end = this.buffer.indexOf(SEPARATOR);
    if (end < 0) return undefined;
    const headers = this.buffer.subarray(0, end).toString('ascii');
    const length = /(?:^|\r\n)content-length:\s*(\d+)/i.exec(headers)?.[1];
    if (length === undefined) {
      // A header block without a length cannot be framed: dropped.
      this.buffer = this.buffer.subarray(end + SEPARATOR.length);
      return UNREADABLE;
    }
    const start = end + SEPARATOR.length;
    if (this.buffer.length < start + Number(length)) return undefined;
    const body = this.buffer.subarray(start, start + Number(length)).toString('utf8');
    this.buffer = this.buffer.subarray(start + Number(length));
    try {
      return JSON.parse(body) as Message;
    } catch {
      return UNREADABLE;
    }
  }

  send(message: Message): void {
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    this.output.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body]));
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: '2.0', method, params });
  }

  /** A request to the client; its answer is not waited for. */
  request(method: string, params: unknown): Id {
    const id = `tactiql-${this.nextId++}`;
    this.send({ jsonrpc: '2.0', id, method, params });
    return id;
  }

  reply(id: Id, result: unknown): void {
    this.send({ jsonrpc: '2.0', id, result });
  }

  fail(id: Id | null, code: number, message: string): void {
    this.send({ jsonrpc: '2.0', id, error: { code, message } });
  }
}
