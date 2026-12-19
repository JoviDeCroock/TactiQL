/**
 * The parts of the language server protocol (3.17) this server uses, written out: the messages
 * it answers and sends, with only the fields it reads or writes.
 */
import type { Position, Range } from './text.ts';

export type { Position, Range };

export const DiagnosticSeverity = { Error: 1, Warning: 2, Information: 3, Hint: 4 } as const;
export const TextDocumentSyncKind = { None: 0, Full: 1, Incremental: 2 } as const;
export const FileChangeType = { Created: 1, Changed: 2, Deleted: 3 } as const;
export const MessageType = { Error: 1, Warning: 2, Info: 3, Log: 4 } as const;

export interface Location {
  uri: string;
  range: Range;
}

export interface LspDiagnostic {
  range: Range;
  severity: number;
  code: string;
  source: 'tactiql';
  message: string;
  relatedInformation?: { location: Location; message: string }[];
  /** What the server finds the diagnostic by again (a code action's request). */
  data?: { id: number };
}

export interface TextEdit {
  range: Range;
  newText: string;
}

export interface TextDocumentEdit {
  textDocument: { uri: string; version: number | null };
  edits: TextEdit[];
}

export interface WorkspaceEdit {
  documentChanges?: TextDocumentEdit[];
  changes?: Record<string, TextEdit[]>;
}

/**
 * A fix as a command (`workspace/executeCommand`): the server makes its edit when it runs, against
 * the text the files have then, and sends it with `workspace/applyEdit`.
 */
export const FIX_COMMAND = 'tactiql.applyFix';

/** A cost lens's command: the server shows every line of the operation's cost (`window/showMessage`). */
export const COST_COMMAND = 'tactiql.showCost';

export interface CostArguments {
  /** The operation's lines in `tactiql diff`, unshortened, and the first stage's note. */
  lines: string[];
}

export interface FixArguments {
  /** The file the diagnostic was published for, and its id there (`LspDiagnostic.data`). */
  uri: string;
  id: number;
}

export interface CodeAction {
  title: string;
  kind: 'quickfix';
  diagnostics: LspDiagnostic[];
  isPreferred?: boolean;
  /** For an edit of open documents, each at its version, on a client that refuses one of another version. */
  edit?: WorkspaceEdit;
  /** Otherwise: made and guarded when it runs. */
  command?: { title: string; command: typeof FIX_COMMAND; arguments: [FixArguments] };
}

export interface InitializeParams {
  capabilities?: {
    workspace?: {
      didChangeWatchedFiles?: { dynamicRegistration?: boolean; relativePatternSupport?: boolean };
      workspaceEdit?: { documentChanges?: boolean };
      applyEdit?: boolean;
      codeLens?: { refreshSupport?: boolean };
      inlayHint?: { refreshSupport?: boolean };
    };
  };
  rootUri?: string | null;
  workspaceFolders?: { uri: string; name: string }[] | null;
  initializationOptions?: ServerOptions;
}

/**
 * `initializationOptions`, all optional. Milliseconds: `debounce` after a change before the
 * module's own check (30), `idle` without a change before the module is checked with what it
 * links (500), `closeDelay` after the last document of a project closes before its checker stops
 * (30000). `holdJobs`: for tests, each check waits for a `tactiql/release` request.
 */
export interface ServerOptions {
  debounce?: number;
  idle?: number;
  closeDelay?: number;
  holdJobs?: boolean;
}

export interface TextDocumentItem {
  uri: string;
  languageId: string;
  version: number;
  text: string;
}

export interface DidChangeParams {
  textDocument: { uri: string; version: number };
  contentChanges: { range?: Range; text: string }[];
}

export interface CodeActionParams {
  textDocument: { uri: string };
  range: Range;
  context: { diagnostics?: LspDiagnostic[]; only?: string[] };
}

export interface HoverParams {
  textDocument: { uri: string };
  position: Position;
}

export interface Hover {
  contents: { kind: 'markdown'; value: string };
  range: Range;
}

export interface ReferenceParams {
  textDocument: { uri: string };
  position: Position;
  context: { includeDeclaration: boolean };
}

export interface DefinitionParams {
  textDocument: { uri: string };
  position: Position;
}

export interface CodeLensParams {
  textDocument: { uri: string };
}

/** What a lens carries for its resolve: the document and version it was made for, its name, and its first stage's title. */
export interface LensData {
  kind: 'lens';
  uri: string;
  version: number;
  name: string;
  title: string;
}

export interface CodeLens {
  range: Range;
  /** A lens's title (no command to run: `''`), or a cost's, which shows all of its lines. */
  command?: { title: string; command: string; arguments?: [CostArguments] };
  data?: LensData;
}

export interface InlayHintParams {
  textDocument: { uri: string };
  range: Range;
}

export interface InlayHint {
  position: Position;
  label: string;
  tooltip: string;
  paddingLeft: boolean;
}

export interface FileEvent {
  uri: string;
  type: number;
}
