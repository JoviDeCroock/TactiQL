/**
 * The edit matrix: every module of a fixture project, edited in each way below, compiled
 * again as two kinds of build tool do (see `compiledAgain`): a dev server, which compiles
 * the edited modules and each one `BuildSession.changed` reports, and webpack, which never
 * asks the session and compiles a module again when a file it was told of changes. What
 * each tool then holds of every module (its code, map and diagnostics: see
 * `describeResult`), and the operations snapshot and manifest, are compared byte for byte
 * with a cold build of the same files. Then the edit is undone, and all of it compared
 * with the cold build from before it. After each step the session's compiler is also checked as
 * an editor and `tactiql check --watch` check it (`check([file])` of each file the step wrote,
 * then `check()`: see `checkText`), against the same checks of the cold build.
 *
 * A cold build of a fixture project takes about ten seconds, and the matrix makes a few
 * thousand edits: each module is edited in a project of its own (`groupsOf`) that holds it,
 * every module it is connected to through imports either way, and the files every module
 * sees (declaration files, scripts, the generated modules). That a group's project compiles
 * each of its modules as the whole project does is checked first, on the cold builds of
 * both: a group where it does not is edited in the whole project. What reaches a module
 * other than through imports (a name looked up across the project, the fields queries
 * select, a type every implementation of which a call runs) is edited in the whole
 * project too, by `wholeProject`: each kind of edit made in every module at once.
 *
 * What is not compared: what no tool reads of a result (an operation's fragments and the
 * modules it depends on, `depends`), and the notes a session hands out once (`notes`).
 * The files a module depends on are compared through what they make webpack compile.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import {
  buildSchema,
  getNamedType,
  isEnumType,
  isLeafType,
  isListType,
  isNonNullType,
  isObjectType,
  isRequiredArgument,
  type GraphQLNamedType,
  type GraphQLObjectType,
} from 'graphql';
import { SyntaxKind, type Node, type SourceFile } from 'typescript/ast';
import { BuildSession, type BackendName, type CheckResult } from '../src/index.ts';
import { closeJsxParser, withTsx } from './jsxCalls.ts';
import { copyTaken } from './projectRuntime.ts';

export { closeJsxParser as closeMatrixParser };

/** One file as a step leaves it: its new text, or null for a file it deletes. */
type Write = { file: string; text: string | null };
/** An edit: one or more steps, each compared after it; undone after the last. */
export interface MatrixEdit {
  readonly kind: string;
  readonly module: string;
  readonly steps: readonly (readonly Write[])[];
}

/** A difference between the session's output and the cold build's. */
export interface MatrixFinding {
  readonly where: 'group' | 'whole project';
  readonly edit: string;
  readonly step: number | 'undone';
  readonly module: string;
  readonly what: string;
  readonly session: string;
  readonly cold: string;
}

export interface MatrixCounts {
  /** Steps compared (each edit's steps and its undoing). */
  steps: number;
  /** Edits made, by kind. */
  edits: Record<string, number>;
  /** Module outputs compared. */
  outputs: number;
  /** Snapshots compared after an edit, before undoing it (a project with errors writes none). */
  snapshots: number;
  /** Whether each group's project holds the module that reads what the whole project reads (see `anchorModule`). */
  anchored: boolean;
  /** Groups, and those edited in the whole project because their own project compiles them otherwise. */
  groups: number;
  /** The modules in each group, largest first. */
  sizes: number[];
  /** Modules edited in a project with the groups their outputs depend on, and those edited in the whole project. */
  grown: string[];
  entangled: string[];
}

const SOURCE = /\.(tsx?|mts|cts)$/;
const SHARED = /(\.d\.[cm]?ts|\/graphql\.ts|\/graphql\.testing\.ts|\/graphql\.cache\.ts)$/;

function listSources(root: string): string[] {
  const out: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory).sort()) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (SOURCE.test(entry)) out.push(path);
    }
  };
  walk(join(root, 'src'));
  return out;
}

/** Relative specifiers a module names (imports, re-exports, `import()`, `require()`, references), as written. */
function specifiersOf(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(
    /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+|<reference\s+path\s*=\s*)['"]([^'"]+)['"]/g,
  )) {
    if (match[1]!.startsWith('.')) found.push(match[1]!);
  }
  return found;
}

function resolveSpecifier(from: string, specifier: string, files: ReadonlySet<string>): string | undefined {
  const base = resolve(dirname(from), specifier);
  const stem = base.replace(/\.[cm]?jsx?$/, '');
  const candidates = [
    base,
    `${stem}.ts`,
    `${stem}.tsx`,
    `${stem}.d.ts`,
    `${stem}.mts`,
    `${stem}.cts`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
  ];
  return candidates.find((candidate) => files.has(candidate));
}

/** Whether every module sees the file: a declaration file, a generated module, a script or one that declares globals. */
function isShared(file: string, text: string): boolean {
  if (SHARED.test(file)) return true;
  if (/\bdeclare\s+global\b|\bdeclare\s+module\b/.test(text)) return true;
  // A script: no import or export at the top level.
  return !/^\s*(import|export)\b/m.test(text);
}

/** The modules connected through imports either way; shared files apart. */
export function groupsOf(root: string): { groups: string[][]; shared: string[] } {
  const files = listSources(root);
  const set = new Set(files);
  const texts = new Map(files.map((file) => [file, readFileSync(file, 'utf8')]));
  const shared = files.filter((file) => isShared(file, texts.get(file)!));
  const sharedSet = new Set(shared);
  const parent = new Map(files.map((file) => [file, file]));
  const find = (file: string): string => {
    while (parent.get(file) !== file) file = parent.get(file)!;
    return file;
  };
  for (const file of files) {
    for (const specifier of specifiersOf(texts.get(file)!)) {
      const target = resolveSpecifier(file, specifier, set);
      if (target && !sharedSet.has(target) && !sharedSet.has(file)) parent.set(find(file), find(target));
    }
  }
  const byRoot = new Map<string, string[]>();
  for (const file of files) {
    if (sharedSet.has(file)) continue;
    const key = find(file);
    byRoot.set(key, [...(byRoot.get(key) ?? []), file]);
  }
  return { groups: [...byRoot.values()], shared };
}

// ---------------------------------------------------------------------------------------
// Edits

type Replace = { start: number; end: number; text: string };
const apply = (text: string, replace: Replace) => text.slice(0, replace.start) + replace.text + text.slice(replace.end);

const isFunctionLike = (node: Node) =>
  node.kind === SyntaxKind.FunctionDeclaration ||
  node.kind === SyntaxKind.FunctionExpression ||
  node.kind === SyntaxKind.ArrowFunction ||
  node.kind === SyntaxKind.MethodDeclaration ||
  node.kind === SyntaxKind.GetAccessor ||
  node.kind === SyntaxKind.SetAccessor ||
  node.kind === SyntaxKind.Constructor;

function walk(node: Node, visit: (node: Node) => boolean | void): void {
  if (visit(node) === true) return;
  node.forEachChild((child) => {
    walk(child, visit);
    return undefined;
  });
}

function first(file: SourceFile, test: (node: Node) => boolean): Node | undefined {
  let found: Node | undefined;
  walk(file, (node) => {
    if (found) return true;
    if (test(node)) {
      found = node;
      return true;
    }
    return false;
  });
  return found;
}

/** A literal changed to another of the same type, or undefined. */
function changedLiteral(node: Node, file: SourceFile, source: string): Replace | undefined {
  const start = node.getStart(file);
  const text = source.slice(start, node.end);
  if (node.kind === SyntaxKind.NumericLiteral && /^\d+$/.test(text))
    return { start, end: node.end, text: String(Number(text) + 1) };
  if (node.kind === SyntaxKind.StringLiteral)
    return { start, end: node.end, text: `${text.slice(0, -1)}x${text.slice(-1)}` };
  if (node.kind === SyntaxKind.TrueKeyword) return { start, end: node.end, text: 'false' };
  if (node.kind === SyntaxKind.FalseKeyword) return { start, end: node.end, text: 'true' };
  return undefined;
}

const isLiteral = (node: Node) =>
  node.kind === SyntaxKind.NumericLiteral ||
  node.kind === SyntaxKind.StringLiteral ||
  node.kind === SyntaxKind.TrueKeyword ||
  node.kind === SyntaxKind.FalseKeyword;

interface EditContext {
  readonly module: string;
  readonly text: string;
  readonly files: ReadonlySet<string>;
  readonly schema: ReturnType<typeof buildSchema>;
}

/** The copy of a module an edit retargets an import to. */
const copyOf = (file: string) => join(dirname(file), `${basename(file, extname(file))}Matrix${extname(file)}`);
/** A specifier for `target` written from `from`, without its extension. */
const specifierFor = (from: string, target: string) => {
  const path = relative(dirname(from), target).replace(/\.(tsx?|mts|cts)$/, '');
  return path.startsWith('.') ? path : `./${path}`;
};

/** The first relative import or re-export that names a module of the project, re-exports first. */
function relativeModuleSpecifier(
  file: SourceFile,
  context: EditContext,
): { start: number; end: number; target: string; quote: string } | undefined {
  const declarations: Node[] = [];
  for (const statement of file.statements) {
    if (statement.kind === SyntaxKind.ExportDeclaration) declarations.unshift(statement);
    else if (statement.kind === SyntaxKind.ImportDeclaration) declarations.push(statement);
  }
  for (const declaration of declarations) {
    const specifier = (declaration as unknown as { moduleSpecifier?: Node & { text: string } }).moduleSpecifier;
    if (!specifier || specifier.kind !== SyntaxKind.StringLiteral || !specifier.text.startsWith('.')) continue;
    const target = resolveSpecifier(context.module, specifier.text, context.files);
    if (!target || SHARED.test(target) || target === context.module) continue;
    const start = specifier.getStart(file);
    return { start, end: specifier.end, target, quote: context.text[start]! };
  }
  return undefined;
}

/** The scalar fields without required arguments of the object types that have every one of `read`. */
function anotherField(schema: ReturnType<typeof buildSchema>, read: ReadonlySet<string>): string | undefined {
  const types = Object.values(schema.getTypeMap()).filter(
    (type): type is GraphQLObjectType => isObjectType(type) && !type.name.startsWith('__'),
  );
  for (const type of types.sort((a, b) => a.name.localeCompare(b.name))) {
    const fields = type.getFields();
    if (![...read].every((name) => name in fields)) continue;
    for (const [name, field] of Object.entries(fields).sort(([a], [b]) => a.localeCompare(b))) {
      if (read.has(name) || field.args.some((arg) => isNonNullType(arg.type))) continue;
      const named = getNamedType(field.type);
      if (isLeafType(named)) return name;
    }
  }
  return undefined;
}

type EditMaker = (file: SourceFile, context: EditContext) => (readonly Write[])[] | undefined;
const one = (context: EditContext, replace: Replace | undefined) =>
  replace ? [[{ file: context.module, text: apply(context.text, replace) }]] : undefined;

/** Each kind of edit: what it does to a module, or undefined where it does not apply. */
export const EDIT_KINDS: Record<string, EditMaker> = {
  // Every position in the module moves.
  'a line added above everything': (_file, context) => [
    [{ file: context.module, text: `// edited by the matrix\n${context.text}` }],
  ],
  'a statement added to a body': (file, context) => {
    const fn = first(
      file,
      (node) => isFunctionLike(node) && (node as unknown as { body?: Node }).body?.kind === SyntaxKind.Block,
    );
    const body = fn && (fn as unknown as { body: Node }).body;
    return one(context, body && { start: body.getStart(file) + 1, end: body.getStart(file) + 1, text: ' void 0;' });
  },
  "a constant's initializer, its type the same": (file, context) => {
    for (const statement of file.statements) {
      if (statement.kind !== SyntaxKind.VariableStatement) continue;
      const literal = first(
        statement as unknown as SourceFile,
        (node) => node.kind === SyntaxKind.NumericLiteral || node.kind === SyntaxKind.StringLiteral,
      );
      const replace = literal && changedLiteral(literal, file, context.text);
      if (replace) return one(context, replace);
    }
    return undefined;
  },
  'a body reads one more field of a parameter': (file, context) => {
    let found: Replace | undefined;
    walk(file, (node) => {
      if (found) return true;
      if (!isFunctionLike(node)) return false;
      const fn = node as unknown as { parameters: readonly (Node & { name: Node })[]; body?: Node };
      if (fn.body?.kind !== SyntaxKind.Block) return false;
      const names: string[] = [];
      for (const parameter of fn.parameters) {
        if (parameter.name.kind === SyntaxKind.Identifier)
          names.push((parameter.name as unknown as { text: string }).text);
        else if (parameter.name.kind === SyntaxKind.ObjectBindingPattern) {
          for (const element of (parameter.name as unknown as { elements: readonly { name: Node }[] }).elements) {
            if (element.name.kind === SyntaxKind.Identifier)
              names.push((element.name as unknown as { text: string }).text);
          }
        }
      }
      for (const name of names) {
        const read = new Set<string>();
        walk(fn.body, (inner) => {
          if (inner.kind !== SyntaxKind.PropertyAccessExpression) return false;
          const access = inner as unknown as { expression: Node & { text?: string }; name: { text: string } };
          if (access.expression.kind === SyntaxKind.Identifier && access.expression.text === name)
            read.add(access.name.text);
          return false;
        });
        if (!read.size) continue;
        const field = anotherField(context.schema, read);
        if (!field) continue;
        const at = fn.body.getStart(file) + 1;
        found = { start: at, end: at, text: ` void ${name}.${field};` };
        return true;
      }
      return false;
    });
    return one(context, found);
  },
  "a default parameter's expression": (file, context) => {
    const parameter = first(
      file,
      (node) =>
        (node.kind === SyntaxKind.Parameter || node.kind === SyntaxKind.BindingElement) &&
        !!(node as unknown as { initializer?: Node }).initializer &&
        isLiteral((node as unknown as { initializer: Node }).initializer),
    );
    return one(
      context,
      parameter && changedLiteral((parameter as unknown as { initializer: Node }).initializer, file, context.text),
    );
  },
  "an enum member's value": (file, context) => {
    const member = first(file, (node) => node.kind === SyntaxKind.EnumMember);
    if (!member) return undefined;
    const initializer = (member as unknown as { initializer?: Node }).initializer;
    if (initializer) return one(context, changedLiteral(initializer, file, context.text));
    return one(context, { start: member.end, end: member.end, text: ' = 100' });
  },
  'a re-export or import retargeted to a copy of its module': (file, context) => {
    const named = relativeModuleSpecifier(file, context);
    if (!named) return undefined;
    const copy = copyOf(named.target);
    if (context.files.has(copy)) return undefined;
    return [
      [
        { file: copy, text: readFileSync(named.target, 'utf8') },
        {
          file: context.module,
          text: apply(context.text, {
            start: named.start,
            end: named.end,
            text: `${named.quote}${specifierFor(context.module, copy)}${named.quote}`,
          }),
        },
      ],
    ];
  },
  'an import that resolves nowhere, its module created, then deleted': (file, context) => {
    const named = relativeModuleSpecifier(file, context);
    if (!named) return undefined;
    const copy = copyOf(named.target);
    if (context.files.has(copy)) return undefined;
    return [
      [
        {
          file: context.module,
          text: apply(context.text, {
            start: named.start,
            end: named.end,
            text: `${named.quote}${specifierFor(context.module, copy)}${named.quote}`,
          }),
        },
      ],
      [{ file: copy, text: readFileSync(named.target, 'utf8') }],
      [{ file: copy, text: null }],
    ];
  },
  'an exported type': (file, context) => {
    for (const statement of file.statements) {
      const exported = (statement as unknown as { modifiers?: readonly Node[] }).modifiers?.some(
        (modifier) => modifier.kind === SyntaxKind.ExportKeyword,
      );
      if (!exported) continue;
      if (statement.kind === SyntaxKind.InterfaceDeclaration) {
        const members = statement as unknown as { members: { pos: number } };
        return one(context, { start: members.members.pos, end: members.members.pos, text: ' matrix?: number;' });
      }
      if (statement.kind === SyntaxKind.TypeAliasDeclaration) {
        const type = (statement as unknown as { type: Node }).type;
        const start = type.getStart(file);
        return one(context, {
          start,
          end: type.end,
          text: `(${context.text.slice(start, type.end)}) & { matrix?: number }`,
        });
      }
    }
    return undefined;
  },
  'a function added': (_file, context) => [
    [{ file: context.module, text: `${context.text}\nexport function matrixAdded() {\n  return 1;\n}\n` }],
  ],
  'a function removed': (file, context) => {
    const fn = file.statements.find((statement) => statement.kind === SyntaxKind.FunctionDeclaration);
    return one(context, fn && { start: fn.getStart(file), end: fn.end, text: '' });
  },
  'a function renamed': (file, context) => {
    const fn = file.statements.find(
      (statement) =>
        statement.kind === SyntaxKind.FunctionDeclaration && (statement as unknown as { name?: Node }).name,
    );
    const name = fn && (fn as unknown as { name: Node }).name;
    return one(context, name && { start: name.end, end: name.end, text: 'Renamed' });
  },
  'a returned value': (file, context) => {
    const statement = first(
      file,
      (node) => node.kind === SyntaxKind.ReturnStatement && !!(node as unknown as { expression?: Node }).expression,
    );
    if (!statement) return undefined;
    const expression = (statement as unknown as { expression: Node }).expression;
    if (expression.kind === SyntaxKind.PropertyAccessExpression) {
      const object = (expression as unknown as { expression: Node }).expression;
      return one(context, {
        start: expression.getStart(file),
        end: expression.end,
        text: context.text.slice(object.getStart(file), object.end),
      });
    }
    if (isLiteral(expression)) return one(context, changedLiteral(expression, file, context.text));
    if (expression.kind === SyntaxKind.ObjectLiteralExpression) {
      const properties = (expression as unknown as { properties: readonly Node[] }).properties;
      if (properties.length < 2) return undefined;
      const last = properties[properties.length - 1]!;
      const before = properties[properties.length - 2]!;
      return one(context, { start: before.end, end: last.end, text: '' });
    }
    return undefined;
  },
  'the module deleted, then created again': (_file, context) => [[{ file: context.module, text: null }]],
  // The module's name is told apart from the files of its name (`moduleName`): its operations and fragments, and the
  // documents spreading them, are renamed though none of their files changes. The file is in a directory beside the
  // module's (one below it leaves the module's name as it is); undoing it deletes the file.
  'a file of its name created in another directory': (_file, context) => {
    if (basename(dirname(context.module)) === 'src') return undefined;
    const namesake = join(dirname(dirname(context.module)), 'namesake', basename(context.module));
    return context.files.has(namesake) ? undefined : [[{ file: namesake, text: 'export const namesake = 1;\n' }]];
  },
  // One below the module's directory: the module nearest the root keeps its name, only the new file takes a directory.
  'a file of its name created in a directory below it': (_file, context) => {
    const namesake = join(dirname(context.module), 'namesake', basename(context.module));
    return context.files.has(namesake) ? undefined : [[{ file: namesake, text: 'export const namesake = 1;\n' }]];
  },
};

/** The edits of a module, kind by kind. */
export function editsOf(
  module: string,
  files: ReadonlySet<string>,
  schema: ReturnType<typeof buildSchema>,
  kinds: readonly string[] = Object.keys(EDIT_KINDS),
): MatrixEdit[] {
  const text = readFileSync(module, 'utf8');
  const out: MatrixEdit[] = [];
  withTsx(text, (file) => {
    const context: EditContext = { module, text, files, schema };
    for (const kind of kinds) {
      const steps = EDIT_KINDS[kind]!(file, context);
      if (steps?.length) out.push({ kind, module, steps });
    }
  });
  return out;
}

// ---------------------------------------------------------------------------------------
// Builds

type Outputs = Map<string, string>;

/**
 * What a build tool reads of a result, as text with the project's root as `<root>`: the code
 * (which holds each operation's document and id), its map, the diagnostics, whether it
 * watches the project or every file, and how many operations it has. The rest of an operation (the
 * fragments it spreads, the modules it depends on, its id where an error leaves no code) no
 * tool reads from a result: `BuildSession.affected` hands a module whose output stays the
 * same again with them as they are now, and the manifest and the operations snapshot,
 * compared on their own, are made from that. What decides when a tool compiles a module again
 * (the files it depends on, `watchesEveryFile`) is not compared: it grows with what other
 * modules asked of the module's analysis, so it depends on the order modules were compiled in,
 * and a tool may watch more than it needs. Watching less shows as an output webpack kept stale
 * (see `compiledAgain`).
 */
function describeResult(root: string, result: SessionResultLike | undefined): string {
  if (!result) return 'not compiled';
  const kept = {
    code: result.code,
    map: result.map,
    diagnostics: result.diagnostics,
    watchesProject: result.watchesProject ?? false,
    operations: result.operations.length,
  };
  return JSON.stringify(kept).split(root).join('<root>');
}

type SessionResultLike = NonNullable<ReturnType<BuildSession['transform']>>;

/**
 * What a check gives, as text with the project's root as `<root>`: its diagnostics, its
 * operations and those it feeds, the operations no one sends, and the manifest. Operations by name and diagnostics as text are sorted: the order a check lists them
 * in follows the order the session met the modules in, which the matrix does not compare.
 */
function checkText(root: string, result: CheckResult): string {
  // All of an operation but the modules it depends on, which follow what the session was asked before (see `describeResult`).
  const operation = ({ dependencies: _, ...rest }: CheckResult['operations'][number]) => rest;
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const kept = {
    diagnostics: result.diagnostics.map((diagnostic) => JSON.stringify(diagnostic)).sort(),
    operations: result.operations.map(operation).sort(byName),
    fed: result.fed.map(operation).sort(byName),
    unsent: result.unsent.map((unsent) => JSON.stringify(unsent)).sort(),
    manifest: result.manifest,
  };
  return JSON.stringify(kept, null, 1).split(root).join('<root>');
}

/** The checks compared after a step: `check()`, and `check([file])` by file. */
type Checks = { readonly whole: string; readonly scoped: ReadonlyMap<string, string> };

/** What a build tool holds of a module: its result as text, and what decides when it compiles it again. */
interface Held {
  readonly output: string;
  /** The files it was told the module depends on (`SessionResult.dependencies`). */
  readonly dependencies: readonly string[];
  readonly operations: number;
  readonly watchesProject: boolean;
  readonly watchesEveryFile: boolean;
}

class Build {
  readonly session: BuildSession;
  readonly outputs: Outputs = new Map();
  /** What a tool holds of each module, as this build compiled it last. */
  readonly held = new Map<string, Held>();
  /** What each module's output depends on, as the session said (to group modules: see `runMatrix`). */
  readonly depends = new Map<
    string,
    {
      files: readonly string[];
      importersOf: readonly string[];
      anything: boolean;
      operations: readonly string[];
      related: readonly string[];
    }
  >();
  readonly root: string;
  readonly snapshot: string;
  constructor(root: string, backend: BackendName, snapshot: string, config: MatrixConfig = {}) {
    this.root = root;
    this.snapshot = snapshot;
    // Exercise changes to what mutations carry for queries in other modules (see anchorModule).
    this.session = new BuildSession({
      config: { mutationResults: 'shared', ...config, root, schema: 'schema.graphql', backend, snapshot } as never,
    });
  }
  /** Starts the session and compiles every module, in the program's order or the reverse of it. */
  async start(order: 'given' | 'reversed' = 'given'): Promise<void> {
    await this.session.start(this.root, { serve: true, production: false });
    const files = [...this.session.compiler!.sourceFiles()];
    for (const file of order === 'given' ? files : files.reverse()) this.compile(file);
  }
  /** Compiles a module as a tool asks for it: undefined for a module that is not there. */
  compile(file: string): Held | undefined {
    if (!existsSync(file)) {
      this.outputs.delete(file);
      this.held.delete(file);
      return undefined;
    }
    const result = this.session.transform(file, readFileSync(file, 'utf8'));
    // A file the program leaves out (`Row.tsx` beside `Row.ts`: TypeScript takes the `.ts`) is no module: the session
    // compiles nothing of it, and a cold build, which compiles the program's files, has nothing of it either.
    if (!result && !this.session.compiler!.sourceFiles().includes(file)) {
      this.outputs.delete(file);
      this.held.delete(file);
      return undefined;
    }
    if (result)
      this.depends.set(file, {
        ...result.depends,
        operations: [...new Set(result.operations.flatMap((operation) => operation.dependencies))],
        related: result.diagnostics.flatMap((diagnostic) => diagnostic.related?.map((location) => location.file) ?? []),
      });
    const held: Held = {
      output: describeResult(this.root, result),
      dependencies: result?.dependencies ?? [],
      operations: result?.operations.length ?? 0,
      watchesProject: !!result?.watchesProject,
      watchesEveryFile: !!result?.watchesEveryFile,
    };
    this.outputs.set(file, held.output);
    this.held.set(file, held);
    return held;
  }
  /** The operations snapshot and the persisted manifest as they are now (`none` for no snapshot). */
  snapshotText(): string {
    rmSync(this.snapshot, { force: true });
    this.session.writeSnapshot();
    const snapshot = existsSync(this.snapshot) ? readFileSync(this.snapshot, 'utf8') : 'none';
    let manifest: string;
    try {
      manifest = this.session.manifest();
    } catch (error) {
      manifest = `no manifest: ${(error as Error).message}`;
    }
    return `${snapshot}\n--- manifest\n${manifest}`.split(this.root).join('<root>');
  }
  /** `check([file])` of each of these files that is a module of the project, then `check()`. */
  checks(files: readonly string[]): Checks {
    const compiler = this.session.compiler!;
    const scoped = new Map<string, string>();
    for (const file of files)
      if (SOURCE.test(file) && !SHARED.test(file) && existsSync(file))
        scoped.set(file, checkText(this.root, compiler.check([file])));
    return { whole: checkText(this.root, compiler.check()), scoped };
  }
  close(): void {
    this.session.close();
  }
}

type Cold = { outputs: Outputs; snapshot: string; depends: Build['depends']; checks: Checks };

async function coldBuild(
  root: string,
  backend: BackendName,
  scratch: string,
  config: MatrixConfig,
  options: {
    inspect?: (session: BuildSession) => void;
    scoped?: readonly string[];
  } = {},
): Promise<Cold> {
  const build = new Build(root, backend, join(scratch, 'cold.operations.graphql'), config);
  try {
    await build.start();
    options.inspect?.(build.session);
    const snapshot = build.snapshotText();
    // Undo can ask the baseline about any file. For a step, make the same
    // scoped checks, in the same order, as the session we compare it with.
    return {
      outputs: build.outputs,
      snapshot,
      depends: build.depends,
      checks: build.checks(options.scoped ?? listSources(root)),
    };
  } finally {
    build.close();
  }
}

/** Where a group's project holds the module `anchorModule` writes. */
const ANCHOR = join('src', 'matrixAnchor.ts');

/** A fixture project's schema. */
export const schemaOf = (fixture: string) => buildSchema(readFileSync(join(fixture, 'schema.graphql'), 'utf8'));

/**
 * A module that reads, type by type, the fields queries select across the whole project
 * (`Compiler.sharedFields`): with `mutationResults: 'shared'` a mutation's result holds them,
 * so a group's project with it compiles its mutations as the whole project does. Undefined
 * where a type is out of its reach (each type is read once, through fields with arguments or
 * fields the project reads anyway, so that it adds no field of its own).
 */
export function anchorModule(
  schema: ReturnType<typeof buildSchema>,
  fieldsOf: (type: string) => readonly string[],
  singleFields?: 'plain' | 'leaves',
): string | undefined {
  const query = schema.getQueryType();
  if (!query) return undefined;
  const literal = (named: GraphQLNamedType): string | undefined => {
    if (isEnumType(named)) return `'${named.getValues()[0]!.name}'`;
    if (named.name === 'Int' || named.name === 'Float') return '1';
    if (named.name === 'Boolean') return 'true';
    if (named.name === 'ID' || named.name === 'String') return "'1'";
    return undefined;
  };
  type Edge = { parent: string; access: string; list: boolean };
  const reached = new Map<string, Edge | null>([[query.name, null]]);
  const queue = [query.name];
  while (queue.length) {
    const name = queue.shift()!;
    const type = schema.getType(name);
    if (!type || !('getFields' in type)) continue;
    const shared = new Set(fieldsOf(name));
    for (const [fieldName, field] of Object.entries((type as GraphQLObjectType).getFields()).sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const target = getNamedType(field.type);
      if (!('getFields' in target) || reached.has(target.name)) continue;
      let access: string | undefined;
      if (field.args.length) {
        const args: string[] = [];
        let ok = true;
        for (const arg of field.args) {
          if (!isNonNullType(arg.type)) continue;
          const value = isListType(arg.type.ofType) ? undefined : literal(getNamedType(arg.type));
          if (value === undefined) ok = false;
          else args.push(`${arg.name}: ${value}`);
        }
        // Without an argument the read would be one of the field (argumentless) the project may not read.
        if (!args.length && !shared.has(fieldName)) {
          const optional = field.args.find(
            (arg) => !isListType(arg.type) && literal(getNamedType(arg.type)) !== undefined,
          );
          if (optional) args.push(`${optional.name}: ${literal(getNamedType(optional.type))}`);
          else ok = false;
        }
        if (!ok) continue;
        access = `${fieldName}(${args.length ? `{ ${args.join(', ')} }` : ''})`;
      } else if (shared.has(fieldName)) {
        // The root's fields are calls, the others properties.
        access = name === query.name ? `${fieldName}()` : fieldName;
      } else continue;
      const list = isListType(isNonNullType(field.type) ? field.type.ofType : field.type);
      reached.set(target.name, { parent: name, access, list });
      queue.push(target.name);
    }
  }
  for (const type of Object.values(schema.getTypeMap())) {
    if (type.name.startsWith('__') || !('getFields' in type)) continue;
    if (fieldsOf(type.name).length && !reached.has(type.name)) return undefined;
  }
  // Only the types on the way to one whose fields the project reads.
  const needed = (name: string): boolean =>
    fieldsOf(name).length > 0 || [...reached].some(([child, edge]) => edge?.parent === name && needed(child));
  // A field read without arguments: the root's fields and those with arguments are calls.
  const bare = (parent: string, field: string) => {
    const type = schema.getType(parent) as GraphQLObjectType;
    const args = type.getFields()[field]!.args;
    // A query with an invalid argument can leave a read without it in sharedFields.
    // Keep the error in its own group. Repeating it here would suppress every snapshot.
    if (args.some(isRequiredArgument)) return undefined;
    return parent === query.name || args.length ? `${field}()` : field;
  };
  let counter = 0;
  const block = (name: string, expression: string, indent: string): string[] => {
    const lines: string[] = [];
    const children = [...reached].filter(([child, edge]) => edge?.parent === name && needed(child)) as [string, Edge][];
    for (const field of fieldsOf(name)) {
      const access = bare(name, field);
      if (access && !children.some(([, edge]) => edge.access === access))
        lines.push(`${indent}void ${expression}.${access};`);
    }
    for (const [child, edge] of children) {
      const variable = `value${++counter}`;
      if (edge.list) {
        lines.push(
          `${indent}${expression}.${edge.access}.map((${variable}) => {`,
          ...block(child, variable, `${indent}  `),
          `${indent}  return null;`,
          `${indent}});`,
        );
      } else {
        lines.push(
          `${indent}const ${variable} = ${expression}.${edge.access};`,
          `${indent}if (${variable}) {`,
          ...block(child, variable, `${indent}  `),
          `${indent}}`,
        );
      }
    }
    return lines;
  };
  // A mutation configured to leave refetching to the document cache
  // carries only what spares a query another request. A list in the
  // same query would force it to refetch, even for these single objects.
  // Some projects also read lists of scalars and fields of the next object
  // in such a query. Try those separately so we add only what matches.
  const singles: string[] = [];
  if (singleFields)
    for (const [name, edge] of reached) {
      if (!edge || edge.parent !== query.name || edge.list) continue;
      const type = schema.getType(name) as GraphQLObjectType;
      const plain = fieldsOf(name).filter((key) => {
        const field = type.getFields()[key]!;
        const result = isNonNullType(field.type) ? field.type.ofType : field.type;
        return (
          !field.args.length && (!isListType(result) || (singleFields === 'leaves' && isLeafType(getNamedType(result))))
        );
      });
      if (plain.length)
        singles.push(
          '',
          `export function useMatrixRead${name}() {`,
          `  const value = startQuery().${edge.access};`,
          ...plain.flatMap((key) => {
            const child = getNamedType(type.getFields()[key]!.type);
            if (singleFields !== 'leaves' || !isObjectType(child)) return [`  void value?.${key};`];
            const leaves = fieldsOf(child.name).filter((field) => {
              const nested = child.getFields()[field]!;
              return !nested.args.length && isLeafType(getNamedType(nested.type));
            });
            return leaves.length ? leaves.map((field) => `  void value?.${key}?.${field};`) : [`  void value?.${key};`];
          }),
          '}',
        );
    }
  return [
    `import { startQuery } from './graphql';`,
    '',
    '/** What the whole project reads (written by the edit matrix). */',
    'export function useMatrixAnchor() {',
    '  const query = startQuery();',
    ...block(query.name, 'query', '  '),
    '}',
    ...singles,
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------------------
// The matrix

/** Options of a fixture's config besides its root, schema, backend and snapshot. */
export type MatrixConfig = Readonly<Record<string, unknown>>;

/** Only complete groups can be resumed. Each has a fresh project and session. */
export interface MatrixProgress {
  readonly done: number;
  readonly counts: MatrixCounts;
}

export interface MatrixOptions {
  readonly backend: BackendName;
  /** A fixture project's directory (with `schema.graphql`, `tsconfig.json` and `src/`). */
  readonly fixture: string;
  /** The kinds of edit (all by default). */
  readonly kinds?: readonly string[];
  /** Options of the fixture's config besides its root, schema and backend (`signals: true`). */
  readonly config?: MatrixConfig;
  /** The kinds of edit of each module, by its path from the fixture's root (`kinds` where it gives none). */
  readonly kindsOf?: (module: string) => readonly string[] | undefined;
  /** Called with each finding as it is found. */
  readonly onFinding?: (finding: MatrixFinding) => void;
  /** Progress of a local run over these same inputs, before the whole-project edits. */
  readonly resume?: MatrixProgress;
  /** Called after each group, with the totals so far. */
  readonly onGroup?: (done: number, total: number, counts: MatrixCounts, differences: number) => void;
  /** The groups to edit, by index (all by default): those of one part of a run split over machines. */
  readonly groups?: (index: number) => boolean;
  /** Only place the groups (no edits): for exploring, never in a test. */
  readonly placeOnly?: boolean;
  /** Whether to make each kind of edit in every module at once in the whole project (by default), or which kinds, by index. */
  readonly wholeProject?: boolean | ((kind: number) => boolean);
}

function writeAll(writes: readonly Write[]): { file: string; event: 'create' | 'update' | 'delete' }[] {
  const events: { file: string; event: 'create' | 'update' | 'delete' }[] = [];
  for (const { file, text } of writes) {
    const existed = existsSync(file);
    if (text === null) {
      if (!existed) continue;
      rmSync(file);
      events.push({ file, event: 'delete' });
    } else {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
      events.push({ file, event: existed ? 'update' : 'create' });
    }
  }
  return events;
}

/**
 * How a build tool decides which modules to compile again after a change, and so what it
 * holds of each. Both compile the modules whose file changed or appeared.
 *
 * - **A dev server** (Vite, Rollup's and esbuild's watch, `tactiql check --watch`) also compiles
 *   the modules the session says are affected (`BuildSession.changed`).
 * - **Webpack** (Rspack and Next too) never asks the session. It compiles again a module that
 *   was told of a file the change touched (`SessionResult.dependencies`), every module with
 *   operations or that watches every file at every change (Next makes them depend on every
 *   file, the unplugin makes them not cacheable), and a module that watches the project when
 *   a file appears or goes.
 */
const TOOLS = ['a dev server', 'webpack'] as const;
type Tool = (typeof TOOLS)[number];

function compiledAgain(
  tool: Tool,
  held: ReadonlyMap<string, Held>,
  events: readonly { file: string; event: string }[],
  affected: readonly string[],
): Set<string> {
  const out = new Set(
    events
      .filter(({ file, event }) => event !== 'delete' && SOURCE.test(file) && !SHARED.test(file))
      .map(({ file }) => file),
  );
  if (tool === 'a dev server') {
    for (const file of affected) out.add(file);
    return out;
  }
  const touched = new Set(events.map(({ file }) => file));
  const appeared = events.some(({ event }) => event !== 'update');
  for (const [module, kept] of held) {
    if (
      kept.operations > 0 ||
      kept.watchesEveryFile ||
      (appeared && kept.watchesProject) ||
      kept.dependencies.some((file) => touched.has(file))
    )
      out.add(module);
  }
  return out;
}

/** Compares what each tool holds, and the snapshot, with a cold build. */
function compare(
  where: MatrixFinding['where'],
  edit: string,
  step: MatrixFinding['step'],
  tools: ReadonlyMap<Tool, ReadonlyMap<string, Held>>,
  snapshot: string,
  checks: Checks,
  cold: Pick<Cold, 'outputs' | 'snapshot' | 'checks'>,
  counts: MatrixCounts,
  report: (finding: MatrixFinding) => void,
): void {
  for (const [tool, held] of tools) {
    for (const module of new Set([...held.keys(), ...cold.outputs.keys()])) {
      counts.outputs++;
      const mine = held.get(module)?.output ?? 'not handed out';
      const theirs = cold.outputs.get(module) ?? 'not in the project';
      if (mine !== theirs) report({ where, edit, step, module, what: `output (${tool})`, session: mine, cold: theirs });
    }
  }
  if (step !== 0 && step !== 'undone' && !cold.snapshot.startsWith('none')) counts.snapshots++;
  if (snapshot !== cold.snapshot)
    report({
      where,
      edit,
      step,
      module: '(snapshot)',
      what: 'operations snapshot',
      session: snapshot,
      cold: cold.snapshot,
    });
  for (const [module, mine] of checks.scoped) {
    const theirs = cold.checks.scoped.get(module) ?? 'not in the project';
    if (mine !== theirs) report({ where, edit, step, module, what: 'check([file])', session: mine, cold: theirs });
  }
  if (checks.whole !== cold.checks.whole)
    report({ where, edit, step, module: '(project)', what: 'check()', session: checks.whole, cold: cold.checks.whole });
}

/** Runs the steps of edits in one project: what each tool holds after each, against a cold build. */
async function editProject(
  where: MatrixFinding['where'],
  root: string,
  scratch: string,
  backend: BackendName,
  edits: readonly { name: string; steps: readonly (readonly Write[])[] }[],
  baseline: Pick<Cold, 'outputs' | 'snapshot' | 'checks'>,
  counts: MatrixCounts,
  report: (finding: MatrixFinding) => void,
  config: MatrixConfig,
): Promise<void> {
  const build = new Build(root, backend, join(scratch, 'session.operations.graphql'), config);
  try {
    await build.start();
    const tools = new Map<Tool, Map<string, Held>>(TOOLS.map((tool) => [tool, new Map(build.held)]));
    compare(where, '(none)', 0, tools, build.snapshotText(), build.checks([]), baseline, counts, report);
    for (const edit of edits) {
      if (where === 'whole project' && process.env.TACTIQL_MATRIX_TRACE)
        console.log(`  ${backend} ${where}: ${edit.name}`);
      const touched = new Map<string, string | null>();
      for (const step of edit.steps)
        for (const { file } of step)
          if (!touched.has(file)) touched.set(file, existsSync(file) ? readFileSync(file, 'utf8') : null);
      const advance = async (writes: readonly Write[], step: MatrixFinding['step']) => {
        const events = writeAll(writes);
        const affected = build.session.changed(events);
        // Each module compiled once in this step, for whichever tool asks first.
        const compiled = new Map<string, Held | undefined>();
        for (const [tool, held] of tools) {
          const again = compiledAgain(tool, held, events, affected);
          for (const { file, event } of events) if (event === 'delete') held.delete(file);
          for (const file of again) {
            if (!compiled.has(file)) compiled.set(file, build.compile(file));
            const now = compiled.get(file);
            if (now) held.set(file, now);
            else held.delete(file);
          }
        }
        counts.steps++;
        const snapshot = build.snapshotText();
        const scoped = writes.map(({ file }) => file);
        const checks = build.checks(scoped);
        const cold = step === 'undone' ? baseline : await coldBuild(root, backend, scratch, config, { scoped });
        compare(where, edit.name, step, tools, snapshot, checks, cold, counts, report);
      };
      let index = 0;
      for (const step of edit.steps) await advance(step, ++index);
      await advance(
        [...touched].map(([file, text]) => ({ file, text })),
        'undone',
      );
    }
  } finally {
    build.close();
  }
}

/** Copies the fixture to a directory of its own; its real path (as the session names files). */
function copyFixture(fixture: string, files?: readonly string[]): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-matrix-')));
  for (const name of ['schema.graphql', 'tsconfig.json']) cpSync(join(fixture, name), join(root, name));
  if (!files) cpSync(join(fixture, 'src'), join(root, 'src'), { recursive: true });
  else
    for (const file of files) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      cpSync(join(fixture, file), join(root, file));
    }
  copyTaken(fixture, root);
  return root;
}

export async function runMatrix(options: MatrixOptions): Promise<{ counts: MatrixCounts; findings: MatrixFinding[] }> {
  const { backend } = options;
  const config = options.config ?? {};
  const fixture = realpathSync(options.fixture);
  const schema = buildSchema(readFileSync(join(fixture, 'schema.graphql'), 'utf8'));
  const counts: MatrixCounts = options.resume?.counts ?? {
    steps: 0,
    edits: {},
    outputs: 0,
    snapshots: 0,
    groups: 0,
    anchored: false,
    sizes: [],
    grown: [],
    entangled: [],
  };
  const findings: MatrixFinding[] = [];
  const report = (finding: MatrixFinding) => {
    findings.push(finding);
    options.onFinding?.(finding);
  };
  const kinds = options.kinds ?? Object.keys(EDIT_KINDS);
  const scratch = mkdtempSync(join(tmpdir(), 'tactiql-matrix-scratch-'));
  const whole = copyFixture(fixture);
  try {
    const { groups, shared } = groupsOf(whole);
    const rel = (file: string) => relative(whole, file);
    let anchor: string | undefined;
    let withSingles: string | undefined;
    let withLeaves: string | undefined;
    const namesakes = new Map<string, readonly string[]>();
    const full = await coldBuild(whole, backend, scratch, config, {
      inspect(session) {
        const fields = (type: string) => session.compiler!.sharedFields(type);
        for (const group of groups) for (const file of group) namesakes.set(file, session.compiler!.namesakesOf(file));
        anchor = anchorModule(schema, fields);
        if (anchor) {
          withSingles = anchorModule(schema, fields, 'plain');
          withLeaves = anchorModule(schema, fields, 'leaves');
        }
      },
    });
    counts.anchored = anchor !== undefined;
    // A diagnostic in the files every group sees can leave the entire run comparing
    // absent snapshots. Check them alone before spending hours on the full matrix.
    if (anchor && options.wholeProject !== false && !options.placeOnly) {
      const root = copyFixture(fixture, shared.map(rel));
      try {
        for (const body of new Set([anchor, withSingles, withLeaves])) {
          if (!body) continue;
          writeFileSync(join(root, ANCHOR), body);
          const cold = await coldBuild(root, backend, scratch, config, { scoped: [] });
          if (cold.snapshot.startsWith('none')) {
            const { diagnostics } = JSON.parse(cold.checks.whole);
            throw new Error(`The shared files and ${ANCHOR} wrote no snapshot.\n${diagnostics.join('\n')}`);
          }
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
    counts.groups = groups.length;
    counts.sizes = groups.map((group) => group.length).sort((a, b) => b - a);
    const groupOf = new Map<string, readonly string[]>();
    for (const group of groups) for (const file of group) groupOf.set(file, group);
    const editsIn = (group: readonly string[], at: (file: string) => string, files: ReadonlySet<string>) => {
      const edits: { name: string; steps: (readonly Write[])[] }[] = [];
      for (const module of group) {
        for (const edit of editsOf(at(module), files, schema, options.kindsOf?.(rel(module)) ?? kinds)) {
          counts.edits[edit.kind] = (counts.edits[edit.kind] ?? 0) + 1;
          edits.push({ name: `${rel(module)}: ${edit.kind}`, steps: [...edit.steps] });
        }
      }
      return edits;
    };
    const completed = options.resume?.done ?? 0;
    let done = completed;
    for (const [index, group] of groups.entries()) {
      if (index < completed) continue;
      if (options.groups && !options.groups(index)) continue;
      const began = performance.now();
      // Try the modules a diagnostic points to or an operation uses before all
      // their dependencies. A method lookup may have consulted hundreds of files.
      // Every attempt must match each module's output in the full project.
      const context = new Set(group);
      const linked = new Set(group);
      const related = new Set(group);
      for (const file of group) {
        const depends = full.depends.get(file);
        for (const other of depends?.related ?? []) for (const member of groupOf.get(other) ?? []) related.add(member);
        for (const other of depends?.operations ?? [])
          for (const member of groupOf.get(other) ?? []) linked.add(member);
        for (const other of [...(depends?.files ?? []), ...(depends?.importersOf ?? [])])
          for (const member of groupOf.get(other) ?? []) context.add(member);
      }
      const names = new Set(group.flatMap((file) => namesakes.get(file) ?? []));
      for (const file of related) context.add(file);
      for (const file of linked) context.add(file);
      let placed = 0;
      const attempts = [{ members: group, body: anchor }];
      if (withSingles !== anchor) attempts.push({ members: group, body: withSingles });
      if (withLeaves !== withSingles) attempts.push({ members: group, body: withLeaves });
      if (related.size > group.length && related.size < context.size)
        attempts.push({ members: [...related], body: anchor });
      if (linked.size > group.length && linked.size < context.size)
        attempts.push({ members: [...linked], body: anchor });
      if (context.size > group.length) {
        attempts.push({ members: [...context], body: anchor });
        // The extra module may itself hold a list a mutation inserts into.
        if (anchor) attempts.push({ members: [...context], body: undefined });
      }
      for (const { members, body } of attempts) {
        const root = copyFixture(fixture, [...shared, ...members].map(rel));
        try {
          const there = (file: string) => join(root, rel(file));
          if (body !== undefined) writeFileSync(join(root, ANCHOR), body);
          // The path of another List.tsx can rename this group's ListQuery.
          // Keep the path alone where the group does not need its contents.
          for (const name of names) {
            if (!groupOf.has(name) || existsSync(there(name))) continue;
            mkdirSync(dirname(there(name)), { recursive: true });
            writeFileSync(there(name), 'export {};\n');
          }
          const cold = await coldBuild(root, backend, scratch, config);
          const same = group.every(
            (file) =>
              cold.outputs.get(there(file))?.split('<root>').join('') ===
              full.outputs.get(file)?.split('<root>').join(''),
          );
          if (!same) continue;
          placed = members.length;
          if (members !== group) counts.grown.push(...group.map(rel));
          if (!options.placeOnly)
            await editProject(
              'group',
              root,
              scratch,
              backend,
              editsIn(group, there, new Set(listSources(root))),
              cold,
              counts,
              report,
              config,
            );
          break;
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }
      if (!placed) counts.entangled.push(...group.map(rel));
      done++;
      if (process.env.TACTIQL_MATRIX_TRACE)
        console.log(
          `  ${backend} ${done}/${groups.length} ${group.map(rel).join(' ')}: ${placed ? 'own' : 'whole'} ${(performance.now() - began).toFixed(0)} ms, ${placed} modules, context ${context.size}`,
        );
      options.onGroup?.(done, groups.length, counts, findings.length);
    }
    // Always replay this session from the start, including modules deferred by a previous run.
    const files = new Set(listSources(whole));
    const deferred = new Set(counts.entangled);
    const wholeEdits = options.placeOnly
      ? []
      : editsIn(
          groups.flat().filter((file) => deferred.has(rel(file))),
          (file) => file,
          files,
        );
    // What reaches a module other than through imports: each kind of edit in every module at once.
    const { wholeProject = true } = options;
    for (const kind of kinds.filter((_kind, index) =>
      typeof wholeProject === 'function' ? wholeProject(index) : wholeProject,
    )) {
      if (kind === 'the module deleted, then created again') continue;
      const byStep: Write[][] = [];
      const claimed = new Set<string>();
      for (const group of groups) {
        for (const module of group) {
          const [edit] = editsOf(module, files, schema, [kind]);
          if (!edit || edit.steps.some((step) => step.some((write) => claimed.has(write.file)))) continue;
          for (const step of edit.steps) for (const write of step) claimed.add(write.file);
          edit.steps.forEach((step, index) => (byStep[index] ??= []).push(...step));
        }
      }
      if (byStep.length) wholeEdits.push({ name: `every module: ${kind}`, steps: byStep });
    }
    if (wholeEdits.length)
      await editProject('whole project', whole, scratch, backend, wholeEdits, full, counts, report, config);
  } finally {
    rmSync(whole, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
  return { counts, findings };
}

/**
 * A fixture of its own made of the groups (see `groupsOf`) that hold these modules (paths from
 * the fixture's root), with the files every module sees: what a matrix of a few named modules
 * runs on. The caller removes the directory.
 */
export function cutOf(fixture: string, modules: readonly string[]): string {
  const real = realpathSync(fixture);
  const { groups, shared } = groupsOf(real);
  const wanted = new Set(modules.map((module) => join(real, module)));
  for (const module of wanted)
    if (!groups.some((group) => group.includes(module)))
      throw new Error(`${relative(real, module)} is no module of ${fixture}`);
  const files = [...shared, ...groups.filter((group) => group.some((file) => wanted.has(file))).flat()];
  return copyFixture(
    real,
    files.map((file) => relative(real, file)),
  );
}

/**
 * The modules a session compiles otherwise when it compiles the project's modules in the
 * reverse of the program's order, and the snapshot and manifest when they differ: nothing a
 * module compiles to may depend on which module the session met first.
 */
export async function orderDifferences(
  fixture: string,
  backend: BackendName,
  config: MatrixConfig = {},
): Promise<string[]> {
  const root = copyFixture(realpathSync(fixture));
  const scratch = mkdtempSync(join(tmpdir(), 'tactiql-matrix-scratch-'));
  try {
    const built = async (order: 'given' | 'reversed') => {
      const build = new Build(root, backend, join(scratch, `${order}.operations.graphql`), config);
      try {
        await build.start(order);
        return { outputs: build.outputs, snapshot: build.snapshotText() };
      } finally {
        build.close();
      }
    };
    const given = await built('given');
    const reversed = await built('reversed');
    const differ: string[] = [];
    for (const file of new Set([...given.outputs.keys(), ...reversed.outputs.keys()])) {
      if (given.outputs.get(file) !== reversed.outputs.get(file)) differ.push(relative(root, file));
    }
    if (given.snapshot !== reversed.snapshot) differ.push('(snapshot and manifest)');
    return differ.sort();
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}
