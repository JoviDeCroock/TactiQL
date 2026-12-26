/**
 * A small language server client for the tests: starts `tactiql lsp --stdio`, frames JSON-RPC
 * messages, keeps every message the server sent, and waits for the next one that matches.
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Compiler, loadConfig } from '@tactiql/compiler';
import { copyExample as copyProject } from '../../compiler/test/example-copy.ts';
import { runJob } from '../src/lsp/jobs.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const bin = join(here, '..', 'bin', 'tactiql.js');
export const todos = join(here, '..', '..', '..', 'examples', 'todos');

export interface Position {
  line: number;
  character: number;
}
export interface Range {
  start: Position;
  end: Position;
}
export interface Diagnostic {
  range: Range;
  severity: number;
  code: string;
  source: string;
  message: string;
  relatedInformation?: { location: { uri: string; range: Range }; message: string }[];
  data?: { id: number };
}
export interface Published {
  uri: string;
  version?: number;
  diagnostics: Diagnostic[];
}
export interface Checked {
  project: string;
  stage: 'module' | 'file' | 'full';
  generation: number;
  dropped: boolean;
  /** Its check stopped because the server had newer text. */
  cancelled: boolean;
  uris: string[];
  ms: number;
}
interface Message {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

/** A copy of the todos example to edit, its packages linked, with a JSON config naming the backend. */
export function copyTodos(root: string, backend: string): string {
  copyProject(todos, root);
  rmSync(join(root, 'tactiql.config.ts'));
  writeFileSync(
    join(root, 'tactiql.config.json'),
    JSON.stringify({ schema: 'schema.graphql', output: 'src/graphql.ts', persisted: true, backend }),
  );
  return root;
}

/** A copy of an example to edit, its packages linked. */
export function copyExample(name: string, root: string): string {
  return copyProject(join(todos, '..', name), root);
}

export const uriOf = (path: string) => pathToFileURL(path).href;

/** The text a range of a text covers, counted independently of the server: lines split at \r\n, \r or \n, UTF-16 characters. */
export function textAt(text: string, range: Range): string {
  const offset = ({ line, character }: Position) => {
    let at = 0;
    for (let index = 0; index < line; index++) {
      const match = /\r\n|\r|\n/g;
      match.lastIndex = at;
      const found = match.exec(text);
      if (!found) return text.length;
      at = found.index + found[0].length;
    }
    return at + character;
  };
  return text.slice(offset(range.start), offset(range.end));
}

/** The position of an offset, counted the same way. */
export function positionAt(text: string, offset: number): Position {
  const lines = text.slice(0, offset).split(/\r\n|\r|\n/);
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

/** A text with LSP text edits applied (as an editor applies a workspace edit). */
export function applyEdits(text: string, edits: readonly { range: Range; newText: string }[]): string {
  const offset = (position: Position) => {
    const lines = text.split(/(?<=\r\n|\r(?!\n)|\n)/);
    let at = 0;
    for (let index = 0; index < position.line; index++) at += lines[index]?.length ?? 0;
    return at + position.character;
  };
  const sorted = edits
    .map((edit) => ({ start: offset(edit.range.start), end: offset(edit.range.end), text: edit.newText }))
    .sort((a, b) => b.start - a.start);
  return sorted.reduce((out, edit) => out.slice(0, edit.start) + edit.text + out.slice(edit.end), text);
}

export class LspClient {
  readonly child: ChildProcessWithoutNullStreams;
  readonly received: Message[] = [];
  stderr = '';
  readonly exited: Promise<number | null>;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private readonly waiting = new Set<() => void>();

  constructor(cwd: string) {
    this.child = spawn(process.execPath, [bin, 'lsp', '--stdio'], { cwd, env: { ...process.env, NO_COLOR: '1' } });
    this.child.stderr.on('data', (chunk) => (this.stderr += chunk));
    this.child.stdout.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      for (;;) {
        const end = this.buffer.indexOf('\r\n\r\n');
        if (end < 0) break;
        const length = Number(/Content-Length: (\d+)/.exec(this.buffer.subarray(0, end).toString('ascii'))![1]);
        if (this.buffer.length < end + 4 + length) break;
        const message = JSON.parse(this.buffer.subarray(end + 4, end + 4 + length).toString('utf8')) as Message;
        this.buffer = this.buffer.subarray(end + 4 + length);
        this.received.push(message);
        // A request of the server (client/registerCapability) is answered.
        if (message.method && message.id !== undefined && message.id !== null)
          this.send({ jsonrpc: '2.0', id: message.id, result: null });
      }
      for (const wake of [...this.waiting]) wake();
    });
    this.exited = new Promise((resolve) =>
      this.child.on('exit', (code) => {
        for (const wake of [...this.waiting]) wake();
        resolve(code);
      }),
    );
  }

  private send(message: Message): void {
    this.sendText(JSON.stringify(message));
  }

  /** A framed message of any text, also one that is no message. */
  sendText(text: string): void {
    const body = Buffer.from(text, 'utf8');
    this.child.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]));
  }

  /** Waits until a message from `from` on matches (the server ended: an error with what it printed). */
  async next<T>(find: (message: Message, index: number) => T | undefined, from = 0): Promise<T> {
    for (;;) {
      for (let index = from; index < this.received.length; index++) {
        const found = find(this.received[index]!, index);
        if (found !== undefined) return found;
      }
      if (this.child.exitCode !== null) throw new Error(`The server ended (${this.child.exitCode}).\n${this.stderr}`);
      await new Promise<void>((resolve) => {
        const wake = () => {
          this.waiting.delete(wake);
          resolve();
        };
        this.waiting.add(wake);
      });
    }
  }

  async request<T = unknown>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    const from = this.received.length;
    this.send({ jsonrpc: '2.0', id, method, params });
    const reply = await this.next((message) => (message.id === id && !message.method ? message : undefined), from);
    if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
    return reply.result as T;
  }

  /** A request whose reply is given whole, an error too, with its id (for `$/cancelRequest`). */
  requestRaw(
    method: string,
    params: unknown,
  ): { id: number; reply: Promise<{ result?: unknown; error?: { code: number; message: string } }> } {
    const id = this.nextId++;
    const from = this.received.length;
    this.send({ jsonrpc: '2.0', id, method, params });
    return { id, reply: this.next((message) => (message.id === id && !message.method ? message : undefined), from) };
  }

  /**
   * A request and notifications after it in one write: the server reads them in one chunk, so it
   * handles the notifications before anything its worker answers to the request.
   */
  requestThen<T = unknown>(
    method: string,
    params: unknown,
    then: readonly { method: string; params: unknown }[],
  ): Promise<T> {
    const id = this.nextId++;
    const from = this.received.length;
    const frame = (message: Message) => {
      const body = Buffer.from(JSON.stringify(message), 'utf8');
      return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]);
    };
    this.child.stdin.write(
      Buffer.concat([
        frame({ jsonrpc: '2.0', id, method, params }),
        ...then.map((message) => frame({ jsonrpc: '2.0', ...message })),
      ]),
    );
    return this.next((message) => (message.id === id && !message.method ? message : undefined), from).then((reply) => {
      if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
      return reply.result as T;
    });
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: '2.0', method, params });
  }

  /** Notifications in one write: the server reads them in one chunk, handled in one turn of its event loop. */
  notifyAll(messages: readonly { method: string; params: unknown }[]): void {
    this.child.stdin.write(
      Buffer.concat(
        messages.map(({ method, params }) => {
          const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', method, params }), 'utf8');
          return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]);
        }),
      ),
    );
  }

  /** The `textDocument/didOpen` notification of a file, to send with others (`notifyAll`). */
  static opening(path: string, text = readFileSync(path, 'utf8'), version = 1) {
    return {
      method: 'textDocument/didOpen',
      params: {
        textDocument: {
          uri: uriOf(path),
          languageId: path.endsWith('x') ? 'typescriptreact' : 'typescript',
          version,
          text,
        },
      },
    };
  }

  /** `workspace`: capabilities of the client's besides documentChanges; `params`: more of initialize's (workspaceFolders). */
  async initialize(
    options: Record<string, unknown> = {},
    workspace: Record<string, unknown> = {},
    params: Record<string, unknown> = {},
  ): Promise<{ capabilities: Record<string, unknown> }> {
    const result = await this.request<{ capabilities: Record<string, unknown> }>('initialize', {
      processId: process.pid,
      rootUri: null,
      capabilities: { workspace: { workspaceEdit: { documentChanges: true }, applyEdit: true, ...workspace } },
      initializationOptions: options,
      ...params,
    });
    this.notify('initialized', {});
    return result;
  }

  open(path: string, text = readFileSync(path, 'utf8'), version = 1): void {
    const { method, params } = LspClient.opening(path, text, version);
    this.notify(method, params);
  }

  change(path: string, version: number, text: string): void {
    this.notify('textDocument/didChange', { textDocument: { uri: uriOf(path), version }, contentChanges: [{ text }] });
  }

  /**
   * Runs a fix command (a code action's `command`): the edit the server sends for it
   * (`workspace/applyEdit`), or undefined when it refused it (and said so).
   */
  async runFix<T = unknown>(command: { command: string; arguments: unknown[] }): Promise<T | undefined> {
    const from = this.received.length;
    await this.request('workspace/executeCommand', command);
    const sent = this.received.slice(from).find((message) => message.method === 'workspace/applyEdit');
    return (sent?.params as { edit: T } | undefined)?.edit;
  }

  /** Index of the next message, to wait for what comes after it. */
  get mark(): number {
    return this.received.length;
  }

  published(uri: string, from = 0): Published[] {
    return this.received
      .slice(from)
      .filter(
        (message) => message.method === 'textDocument/publishDiagnostics' && (message.params as Published).uri === uri,
      )
      .map((message) => message.params as Published);
  }

  checks(from = 0): Checked[] {
    return this.received
      .slice(from)
      .filter((message) => message.method === 'tactiql/checked')
      .map((message) => message.params as Checked);
  }

  /** The next `tactiql/checked` of a stage (not dropped) from `from` on. */
  checked(stage: Checked['stage'], from = 0, dropped = false): Promise<Checked> {
    return this.next(
      (message) =>
        message.method === 'tactiql/checked' &&
        (message.params as Checked).stage === stage &&
        (message.params as Checked).dropped === dropped
          ? (message.params as Checked)
          : undefined,
      from,
    );
  }

  /** The next `tactiql/checked` of a stage that published a document, from `from` on. */
  covered(stage: Checked['stage'], uri: string, from = 0): Promise<Checked> {
    return this.next((message) => {
      const checked = message.params as Checked;
      return message.method === 'tactiql/checked' &&
        checked.stage === stage &&
        !checked.dropped &&
        checked.uris.includes(uri)
        ? checked
        : undefined;
    }, from);
  }

  /** The last publication of a document's diagnostics from `from` on (it must have one). */
  last(uri: string, from = 0): Published {
    const all = this.published(uri, from);
    if (!all.length) throw new Error(`No diagnostics of ${uri} were published.`);
    return all[all.length - 1]!;
  }

  async stop(): Promise<number | null> {
    if (this.child.exitCode === null) {
      await this.request('shutdown', null);
      this.notify('exit', null);
    }
    return this.exited;
  }
}

/** Whether a process is running, by its pid (`ps`, no signal sent). */
export function running(pid: number): boolean {
  return spawnSync('ps', ['-o', 'pid=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim() !== '';
}

/** The child processes of a process (a server's checkers), with their state: `Z` is one that ended and was not reaped. */
export function childrenOf(pid: number): { pid: number; stat: string; command: string }[] {
  return spawnSync('ps', ['-A', '-o', 'pid=,ppid=,stat=,command='], { encoding: 'utf8' })
    .stdout.split('\n')
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      return match && Number(match[2]) === pid ? [{ pid: Number(match[1]), stat: match[3]!, command: match[4]! }] : [];
    });
}

export function writeProjectFile(root: string, file: string, text: string): string {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

/** Releases each job held from `from` on, until a check of `stage` is published (`tactiql/checked`, not dropped). */
export async function releaseUntil(client: LspClient, stage: string, from: number): Promise<void> {
  for (let cursor = from; ;) {
    const next = await client.next((message, index) => {
      const params = message.params as { stage: string; dropped?: boolean };
      if (message.method === 'tactiql/held') return { held: true, after: index + 1 };
      return message.method === 'tactiql/checked' && params.stage === stage && !params.dropped
        ? { held: false, after: index + 1 }
        : undefined;
    }, cursor);
    if (!next.held) return;
    cursor = next.after;
    await client.request('tactiql/release', null);
  }
}

/** What the whole check publishes for `file` with `text` on a fresh compiler of the project: each code and range. */
export async function freshDiagnostics(
  root: string,
  file: string,
  text: string,
): Promise<{ code: string; range: Diagnostic['range'] }[]> {
  const compiler = await Compiler.create(await loadConfig(root), undefined, { writes: false });
  try {
    const result = runJob(compiler, {
      type: 'job',
      stage: 'full',
      files: [file],
      generation: 0,
      overlay: { [file]: text },
      asOnDisk: {},
      restored: [],
      changed: [],
      created: [],
      deleted: [],
    });
    return result.diagnostics
      .filter((wire) => wire.diagnostic.file === file)
      .map((wire) => ({ code: wire.diagnostic.code, range: wire.range }));
  } finally {
    compiler.close();
  }
}
