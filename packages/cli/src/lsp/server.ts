/**
 * `tactiql lsp --stdio`: a language server that publishes TactiQL's diagnostics for the
 * documents an editor has open, unsaved text included, and offers the compiler's fixes as code
 * actions. Each project (the nearest tactiql config above a document) gets a checker of its own,
 * started when its first document opens and stopped a while after its last one closes. It
 * writes nothing into the project.
 */
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inNodeModules, isBelow } from '@tactiql/compiler';
import { Connection, ErrorCodes, type Id, type Message } from './jsonrpc.ts';
import { CANCELLED, Project, type Document, type ProjectHost } from './project.ts';
import {
  COST_COMMAND,
  FIX_COMMAND,
  MessageType,
  TextDocumentSyncKind,
  type CostArguments,
  type FixArguments,
  type CodeActionParams,
  type Hover,
  type HoverParams,
  type Location,
  type ReferenceParams,
  type CodeLens,
  type CodeLensParams,
  type DefinitionParams,
  type InlayHint,
  type InlayHintParams,
  type DidChangeParams,
  type FileEvent,
  type InitializeParams,
  type LspDiagnostic,
  type TextDocumentItem,
} from './protocol.ts';
import { applyChanges } from './text.ts';

const CONFIG_FILES = ['tactiql.config.ts', 'tactiql.config.mts', 'tactiql.config.mjs', 'tactiql.config.js', 'tactiql.config.json'];

/** A module the compiler can read: TypeScript or JavaScript, not a declaration file, not a package's. */
const SOURCE = /\.[cm]?[jt]sx?$/;
/** A file that may be a project's operations snapshot (its config names it): opened, it starts its project to say. */
const GRAPHQL = /\.(graphql|gql)$/;

/** The config of the project a file is in: the nearest tactiql.config.* above it. */
export function configAbove(file: string): string | undefined {
  for (let directory = dirname(file); ; directory = dirname(directory)) {
    for (const name of CONFIG_FILES) {
      const candidate = join(directory, name);
      if (existsSync(candidate)) return candidate;
    }
    if (dirname(directory) === directory) return undefined;
  }
}

/** The path of a file URI as the checker names it (symbolic links resolved, also of a file not yet on disk). */
function pathOf(uri: string): string | undefined {
  if (!uri.startsWith('file:')) return undefined;
  const path = fileURLToPath(uri);
  try {
    return realpathSync.native(path);
  } catch {
    try {
      return join(realpathSync.native(dirname(path)), basename(path));
    } catch {
      return path;
    }
  }
}

/** Serves the protocol on `input` and `output` until `exit`; resolves with the exit code (0 after `shutdown`). */
export function serve(input: Readable, output: Writable, version: string): Promise<number> {
  return new Promise((resolve) => {
    new Server(input, output, version, resolve);
  });
}

class Server {
  private readonly connection: Connection;
  private readonly version: string;
  private readonly done: (code: number) => void;
  private readonly projects = new Map<string, Project>();
  /** Projects stopped, as `tactiql/status` reports them. */
  private readonly stopped: ReturnType<Project['status']>[] = [];
  /** By URI: two URIs of one file (a symbolic link) are two documents of one path. */
  /** Each open document, by URI; `aside`: not a module (an operations snapshot), its project only watches it. */
  private readonly documents = new Map<string, Document & { project: Project | undefined; aside: boolean }>();
  private initialized = false;
  private shuttingDown = false;
  private finished = false;
  private options = { debounce: 30, idle: 500, closeDelay: 30_000, holdJobs: false };
  private documentChanges = false;
  /** Whether the editor applies an edit the server sends (`workspace/applyEdit`), which a fix command needs. */
  private applyEdit = false;
  /** Whether the editor asks for the lenses again when told to (`workspace/codeLens/refresh`). */
  private lensRefresh = false;
  /** Whether the editor asks for the inlay hints again when told to (`workspace/inlayHint/refresh`). */
  private hintRefresh = false;
  private watchFiles = false;
  /** Whether the editor watches a pattern relative to a directory it names (outside the workspace folders). */
  private relativePatterns = false;
  /** The workspace folders' paths: the editor watches files in them for the globs registered at `initialized`. */
  private folders: string[] = [];
  /** Files outside them the editor was asked to watch. */
  private readonly outside = new Set<string>();
  /** Of each question (hover, references) not answered yet, by request id: what `$/cancelRequest` aborts. */
  private readonly cancels = new Map<Id, AbortController>();

  constructor(input: Readable, output: Writable, version: string, done: (code: number) => void) {
    this.version = version;
    this.done = done;
    this.connection = new Connection(input, output, (message) => this.received(message), () => void this.finish(1));
  }

  private received(message: Message): void {
    if (!('method' in message)) return;
    if ('id' in message && message.id !== undefined) {
      void this.request(message.id, message.method, message.params);
      return;
    }
    // A question that has not reached the worker is answered as cancelled, and never asked.
    if (message.method === '$/cancelRequest') {
      this.cancels.get((message.params as { id: Id } | undefined)?.id as Id)?.abort();
      return;
    }
    // Before initialize and after shutdown a notification is dropped, as the protocol says, but exit.
    // So is one of the protocol's own ($/setTrace) the server has no use for.
    if (((!this.initialized || this.shuttingDown) && message.method !== 'exit') || message.method.startsWith('$/')) return;
    try {
      this.notification(message.method, message.params);
    } catch (error) {
      this.log(`tactiql: ${message.method} failed: ${(error as Error).stack ?? error}`);
    }
  }

  private async request(id: Id, method: string, params: unknown): Promise<void> {
    if (!this.initialized && method !== 'initialize') return this.connection.fail(id, ErrorCodes.ServerNotInitialized, 'The server is not initialized.');
    if (this.shuttingDown) return this.connection.fail(id, ErrorCodes.InvalidRequest, 'The server is shutting down.');
    if (this.initialized && method === 'initialize') return this.connection.fail(id, ErrorCodes.InvalidRequest, 'The server is initialized already.');
    try {
      switch (method) {
        case 'initialize':
          return this.connection.reply(id, this.initialize(params as InitializeParams));
        case 'shutdown':
          this.shuttingDown = true;
          await Promise.all([...this.projects.values()].map((project) => project.shutdown()));
          return this.connection.reply(id, null);
        case 'textDocument/codeAction':
          return this.connection.reply(id, this.codeActions(params as CodeActionParams));
        case 'textDocument/hover':
          return await this.answer(id, (signal) => this.hover(params as HoverParams, signal));
        case 'textDocument/references':
          return await this.answer(id, (signal) => this.references(params as ReferenceParams, signal));
        case 'textDocument/codeLens':
          return await this.answer(id, (signal) => this.codeLenses(params as CodeLensParams, signal));
        case 'codeLens/resolve':
          return await this.answer(id, (signal) => this.resolveCodeLens(params as CodeLens, signal));
        case 'textDocument/definition':
          return await this.answer(id, (signal) => this.definition(params as DefinitionParams, signal));
        case 'textDocument/inlayHint':
          return await this.answer(id, (signal) => this.inlayHints(params as InlayHintParams, signal));
        case 'workspace/executeCommand':
          return this.connection.reply(id, this.executeCommand(params as { command: string; arguments?: unknown[] }));
        case 'tactiql/status':
          return this.connection.reply(id, { projects: [...this.projects.values()].map((project) => project.status()), stopped: this.stopped, pid: process.pid });
        case 'tactiql/release':
          return this.connection.reply(id, [...this.projects.values()].filter((project) => project.releaseHeld((params as { fail?: string } | null)?.fail)).length);
        default:
          return this.connection.fail(id, ErrorCodes.MethodNotFound, `Unknown method ${method}.`);
      }
    } catch (error) {
      this.connection.fail(id, ErrorCodes.InternalError, `tactiql: ${method} failed: ${(error as Error).message}`);
    }
  }

  private initialize(params: InitializeParams) {
    this.initialized = true;
    const given = params.initializationOptions ?? {};
    const number = (value: unknown, fallback: number) => (typeof value === 'number' && value >= 0 ? value : fallback);
    this.options = {
      debounce: number(given.debounce, this.options.debounce),
      idle: number(given.idle, this.options.idle),
      closeDelay: number(given.closeDelay, this.options.closeDelay),
      holdJobs: given.holdJobs === true,
    };
    this.documentChanges = params.capabilities?.workspace?.workspaceEdit?.documentChanges === true;
    this.applyEdit = params.capabilities?.workspace?.applyEdit === true;
    this.lensRefresh = params.capabilities?.workspace?.codeLens?.refreshSupport === true;
    this.hintRefresh = params.capabilities?.workspace?.inlayHint?.refreshSupport === true;
    this.watchFiles = params.capabilities?.workspace?.didChangeWatchedFiles?.dynamicRegistration === true;
    this.relativePatterns = params.capabilities?.workspace?.didChangeWatchedFiles?.relativePatternSupport === true;
    const folders = params.workspaceFolders?.map((folder) => folder.uri) ?? (params.rootUri ? [params.rootUri] : []);
    this.folders = folders.flatMap((uri) => pathOf(uri) ?? []);
    return {
      capabilities: {
        positionEncoding: 'utf-16',
        textDocumentSync: { openClose: true, change: TextDocumentSyncKind.Incremental, save: { includeText: false } },
        codeActionProvider: { codeActionKinds: ['quickfix'] },
        hoverProvider: true,
        referencesProvider: true,
        codeLensProvider: { resolveProvider: true },
        definitionProvider: true,
        inlayHintProvider: true,
        executeCommandProvider: { commands: [FIX_COMMAND, COST_COMMAND] },
      },
      serverInfo: { name: 'tactiql', version: this.version },
    };
  }

  private notification(method: string, params: unknown): void {
    switch (method) {
      case 'initialized':
        if (this.watchFiles) {
          // Modules, schemas, configs and tsconfigs changed by something else than the editor (git, codegen).
          // And the lockfiles the commands in messages are written for (`runner`).
          const globs = ['**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}', '**/*.{graphql,gql,json}', '**/tactiql.config.*', '**/{pnpm-lock.yaml,pnpm-workspace.yaml,yarn.lock,bun.lock,bun.lockb}'];
          this.connection.request('client/registerCapability', {
            registrations: [{ id: 'tactiql-files', method: 'workspace/didChangeWatchedFiles', registerOptions: { watchers: globs.map((globPattern) => ({ globPattern })) } }],
          });
        }
        return;
      case 'exit':
        void this.finish(this.shuttingDown ? 0 : 1);
        return;
      case 'textDocument/didOpen':
        return this.opened((params as { textDocument: TextDocumentItem }).textDocument);
      case 'textDocument/didChange': {
        const { textDocument, contentChanges } = params as DidChangeParams;
        const document = this.document(textDocument.uri);
        if (!document) return;
        const before = document.text;
        const { text, edits } = applyChanges(before, contentChanges);
        document.text = text;
        document.version = textDocument.version;
        // An operations snapshot is checked as the file on disk: at its save, or a change of the file.
        if (!document.aside) document.project?.change(document, edits, before);
        return;
      }
      case 'textDocument/didSave': {
        const document = this.document((params as { textDocument: { uri: string } }).textDocument.uri);
        if (document?.aside) document.project?.saveAside(document);
        else document?.project?.save(document);
        return;
      }
      case 'textDocument/didClose': {
        const document = this.document((params as { textDocument: { uri: string } }).textDocument.uri);
        if (!document) return;
        this.documents.delete(document.uri);
        if (document.aside) document.project?.closeAside(document);
        else document.project?.close(document);
        return;
      }
      case 'workspace/didChangeWatchedFiles':
        for (const change of (params as { changes: FileEvent[] }).changes) {
          const path = pathOf(change.uri);
          if (!path) continue;
          for (const project of this.projects.values()) {
            // What makes the project what it is (a tsconfig it extends from elsewhere included), else a file under its root.
            if (project.watches(path) || (!inNodeModules(path) && (path === project.configFile || isBelow(project.root, path)))) {
              project.fileChanged(path, change.type);
            }
          }
        }
        return;
    }
  }

  private document(uri: string) {
    return this.documents.get(uri);
  }

  /** A document opened, or opened again (it replaces the one of its URI). */
  private opened(item: TextDocumentItem): void {
    const path = pathOf(item.uri);
    if (!path) return;
    const aside = GRAPHQL.test(path);
    const document = { uri: item.uri, path, version: item.version, text: item.text, overlaid: false, project: undefined as Project | undefined, aside };
    const before = this.documents.get(item.uri);
    this.documents.set(item.uri, document);
    const project = this.projectOf(path);
    // Opened again: its project replaces the document (below); another one, or none (a config added or removed since), closes it.
    if (before?.project && (before.project !== project || before.aside !== aside)) {
      if (before.aside) before.project.closeAside(before);
      else before.project.close(before);
    }
    if (!project) return;
    document.project = project;
    if (aside) project.openAside(document);
    else project.open(document);
  }

  private projectOf(path: string): Project | undefined {
    if (!(SOURCE.test(path) || GRAPHQL.test(path)) || /\.d\.[cm]?ts$/.test(path) || inNodeModules(path)) return undefined;
    const configFile = configAbove(path);
    if (!configFile) return undefined;
    let project = this.projects.get(configFile);
    // One that shuts down takes no document: a new one is made, and replaces it.
    if (!project || project.state === 'closed') {
      project = new Project(configFile, dirname(configFile), this.host());
      this.projects.set(configFile, project);
    }
    return project;
  }

  private host(): ProjectHost {
    return {
      debounce: this.options.debounce,
      idle: this.options.idle,
      closeDelay: this.options.closeDelay,
      holdJobs: this.options.holdJobs,
      documentChanges: this.documentChanges,
      applyEdit: this.applyEdit,
      sendEdit: (label, edit) => {
        if (!this.finished) this.connection.request('workspace/applyEdit', { label, edit });
      },
      publish: (uri, version, diagnostics: LspDiagnostic[]) => {
        if (!this.finished) this.connection.notify('textDocument/publishDiagnostics', { uri, ...(version === undefined ? {} : { version }), diagnostics });
      },
      notify: (method, params) => {
        if (!this.finished) this.connection.notify(method, params);
      },
      log: (message) => this.log(message),
      warn: (message) => {
        if (this.finished) return;
        this.connection.notify('window/showMessage', { type: MessageType.Warning, message });
        this.log(message);
      },
      error: (message) => {
        if (this.finished) return;
        this.connection.notify('window/showMessage', { type: MessageType.Error, message });
        this.log(message);
      },
      uriOf: (path) => {
        for (const document of this.documents.values()) if (document.path === path) return document.uri;
        return pathToFileURL(path).href;
      },
      watch: (files) => this.watch(files),
      refreshWhole: () => {
        if (this.finished) return;
        if (this.lensRefresh) this.connection.request('workspace/codeLens/refresh', null);
        if (this.hintRefresh) this.connection.request('workspace/inlayHint/refresh', null);
      },
      openDocument: (path) => {
        let found: Document | undefined;
        for (const document of this.documents.values()) if (document.path === path) found = document;
        return found;
      },
      closed: (project) => {
        this.stopped.push(project.status());
        if (this.projects.get(project.configFile) === project) this.projects.delete(project.configFile);
        for (const document of this.documents.values()) if (document.project === project) document.project = undefined;
      },
    };
  }

  /**
   * Asks the editor to watch the files of a project outside the workspace folders (a tsconfig
   * extended from a directory above), by a pattern relative to the directory of each, when it can.
   */
  private watch(files: readonly string[]): void {
    if (!this.watchFiles || !this.relativePatterns || this.finished) return;
    const outside = files.filter((file) => !this.outside.has(file) && !this.folders.some((folder) => isBelow(folder, file)));
    if (!outside.length) return;
    for (const file of outside) this.outside.add(file);
    this.connection.request('client/registerCapability', {
      registrations: [{
        id: `tactiql-outside-${this.outside.size}`,
        method: 'workspace/didChangeWatchedFiles',
        registerOptions: { watchers: outside.map((file) => ({ globPattern: { baseUri: pathToFileURL(dirname(file)).href, pattern: basename(file) } })) },
      }],
    });
  }

  private codeActions(params: CodeActionParams) {
    if (params.context.only && !params.context.only.some((kind) => kind === 'quickfix' || kind === '')) return [];
    const document = this.document(params.textDocument.uri);
    // A file that is not open (an operations snapshot's fix asked from the problems list) has the fixes published for it.
    const path = document?.path ?? pathOf(params.textDocument.uri);
    if (path === undefined) return [];
    // No module (an operations snapshot): the fixes of the project that published for it.
    const project = document?.project ?? [...this.projects.values()].find((each) => each.publishes(path));
    if (!project) return [];
    const ids = new Set((params.context.diagnostics ?? []).flatMap((diagnostic) => (typeof diagnostic.data?.id === 'number' ? [diagnostic.data.id] : [])));
    return project.codeActions(path, document, params.range, ids);
  }

  /** Answers a question, or RequestCancelled for one cancelled (or replaced) before the worker was asked. */
  private async answer(id: Id, asking: (signal: AbortSignal) => Promise<unknown>): Promise<void> {
    const controller = new AbortController();
    this.cancels.set(id, controller);
    try {
      const found = await asking(controller.signal);
      if (found === CANCELLED) this.connection.fail(id, ErrorCodes.RequestCancelled, 'Cancelled before it ran.');
      else this.connection.reply(id, found);
    } finally {
      this.cancels.delete(id);
    }
  }

  /** The open module of a URI, with its project; none for a document of no project or one kept aside (a .graphql file). */
  private module(uri: string): (Document & { project: Project }) | undefined {
    const document = this.document(uri);
    return document?.project && !document.aside ? (document as Document & { project: Project }) : undefined;
  }

  /** What the read at a position of an open document fetches (`hoverAt`); null elsewhere, and for a text that is no longer the document's. */
  private async hover(params: HoverParams, signal: AbortSignal): Promise<Hover | null | typeof CANCELLED> {
    const document = this.module(params.textDocument.uri);
    const found = document && (await document.project.ask(document, 'hover', { position: params.position }, signal));
    // The command it names (all of the operations, past the ones it lists) as the project runs it.
    return found === CANCELLED ? found : found ? { contents: { kind: 'markdown', value: document.project.say(found.markdown) }, range: found.range } : null;
  }

  /** Every read of the field read, or declared in the generated module, at a position of an open document (`readsAt`, see `Project.ask`); null elsewhere, as for a hover. */
  private async references(params: ReferenceParams, signal: AbortSignal): Promise<Location[] | null | typeof CANCELLED> {
    const document = this.module(params.textDocument.uri);
    const found = document && (await document.project.ask(document, 'references', { position: params.position, declaration: params.context?.includeDeclaration === true }, signal));
    return found === CANCELLED ? found : found ? found.map((place) => ({ uri: document.project.uriOf(place.file), range: place.range })) : null;
  }

  /** Where the schema file defines the field at a position (`schemaAt`), from a read or from the field's member in the generated module; null elsewhere, and for a schema read from an introspection result. */
  private async definition(params: DefinitionParams, signal: AbortSignal): Promise<Location[] | null | typeof CANCELLED> {
    const document = this.module(params.textDocument.uri);
    const found = document && (await document.project.ask(document, 'definition', { position: params.position }, signal));
    return found === CANCELLED ? found : found ? found.map((place) => ({ uri: document.project.uriOf(place.file), range: place.range })) : null;
  }

  /**
   * The lenses of an open module (`lensesIn`): an operation's title at once; a fragment's and a
   * mutation's, whose second stage says more, when the editor resolves them (`resolveLens`). After
   * each, on its line, what an edit of the module costs its operations (`Project.lenses`), each
   * with the command that shows all of that cost's lines.
   */
  private async codeLenses(params: CodeLensParams, signal: AbortSignal): Promise<CodeLens[] | null | typeof CANCELLED> {
    const document = this.module(params.textDocument.uri);
    const found = document && (await document.project.lenses(document, signal));
    if (!found || found === CANCELLED) return found ?? null;
    return found.map((lens): CodeLens => {
      if (lens.kind === 'cost' || lens.kind === 'more') return { range: lens.range, command: { title: lens.title, command: COST_COMMAND, arguments: [{ lines: lens.lines ?? [] }] } };
      if (!lens.resolvable) return { range: lens.range, command: { title: lens.title, command: '' } };
      return { range: lens.range, data: { kind: 'lens', uri: document.uri, version: document.version, name: lens.name, title: lens.title } };
    });
  }

  /** A lens's second stage (`resolveLens`); its first stage's title for a document changed since, or when there is none. */
  private async resolveCodeLens(lens: CodeLens, signal: AbortSignal): Promise<CodeLens | typeof CANCELLED> {
    const data = lens.data;
    if (data?.kind !== 'lens') return lens;
    const document = this.module(data.uri);
    const found = document && document.version === data.version ? await document.project.ask(document, 'lens', { name: data.name }, signal) : null;
    if (found === CANCELLED) return found;
    return { ...lens, command: { title: found?.title ?? data.title, command: '' } };
  }

  /** The inlay hints of a range of an open module (`listHintsIn`): the most objects a list read inside a list is fetched for. */
  private async inlayHints(params: InlayHintParams, signal: AbortSignal): Promise<InlayHint[] | null | typeof CANCELLED> {
    const document = this.module(params.textDocument.uri);
    const found = document && (await document.project.ask(document, 'hints', { range: params.range }, signal));
    return found === CANCELLED ? found : found ? found.map((hint) => ({ position: hint.position, label: hint.label, tooltip: hint.tooltip, paddingLeft: true })) : null;
  }

  /** Runs a command: a cost lens's shows all of its lines; a fix's edit, made against the files' text now, is sent to the editor, or it says why not. */
  private executeCommand(params: { command: string; arguments?: unknown[] }): null {
    if (params.command === COST_COMMAND) {
      const [cost] = (params.arguments ?? []) as CostArguments[];
      if (!cost || !Array.isArray(cost.lines)) throw new Error(`${COST_COMMAND} takes the lines to show.`);
      this.connection.notify('window/showMessage', { type: MessageType.Info, message: cost.lines.join('\n') });
      return null;
    }
    const [fix] = (params.arguments ?? []) as FixArguments[];
    if (params.command !== FIX_COMMAND || !fix || typeof fix.uri !== 'string' || typeof fix.id !== 'number') {
      throw new Error(`Unknown command ${params.command}.`);
    }
    const document = this.document(fix.uri);
    const path = document?.path ?? pathOf(fix.uri);
    const project = path === undefined ? undefined : document?.project ?? [...this.projects.values()].find((each) => each.publishes(path));
    if (path === undefined || !project?.applyFix(path, fix.id)) {
      const message = 'tactiql: the fix was made for text that has changed since, so it was not applied. Ask for it again once the file is checked.';
      this.connection.notify('window/showMessage', { type: MessageType.Warning, message });
    }
    return null;
  }

  private log(message: string): void {
    if (!this.finished) this.connection.notify('window/logMessage', { type: MessageType.Log, message });
  }

  private async finish(code: number): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    await Promise.all([...this.projects.values()].map((project) => project.shutdown()));
    this.done(code);
  }
}
