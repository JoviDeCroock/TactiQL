/**
 * Questions about one part of the project, answered without analysing all of it: which
 * operations have a name (`tactiql print <Name>`), and which include the fragments of a
 * module (`tactiql print <file>`, `tactiql why`, where a nested feed's first page is sent).
 * The answers are the whole project's, in the order `Compiler.check()` lists operations.
 *
 * Operations by name. An operation's name is its module's name (`Compiler.moduleNameFor`), then
 * `_` and the name of the function it is started in (an identifier, a property's name,
 * `Class_method`), then a suffix made of fixed words (`Query`, `PagesQuery`, `Mutation`,
 * `Subscription`), names written in the module (the binding of a feed, a mutation's field)
 * and an ordinal. So a module can hold an operation whose name contains a text only when
 * the text is a run of those pieces: the end of one, whole ones, the start of one. That is
 * decided on the module's text alone; the modules that pass are analysed. A function may
 * also be named by a computed key (`{ [key]: () => ... }`, with `const key` in another
 * module): a module that may have one can start an operation of any name.
 *
 * Operations including a module's fragments. A fragment F of module M is spread or merged
 * into a selection of another module X only when X's analysis reaches the function F
 * belongs to, or reads it merges into X's query:
 * - X names the function, through imports (a call, an element, an alias, a registry it
 *   imports): X imports M, directly or not;
 * - M's reads are merged into X's query (a hook's, a definition's, a context provider's, a
 *   live query's, a computed's): X is among M's `feeds`;
 * - a module W that names the function passes it to X's function, which calls it with
 *   schema data (a callback, a prop, through components that pass it on): X is among W's
 *   `callbackFeeds`;
 * - W puts the function in the value of a context it provides, and X reads it from the
 *   context and calls it (`providedFunctionContexts`, then the context's readers);
 * - W writes the function as a member (a method, a property of an object, an assignment),
 *   and X calls a member of that name of a class or interface type, which runs every
 *   implementation of the project (`functionMemberNames`, then the modules whose text
 *   holds the name). A prototype set, or a member written under a name the compiler cannot
 *   tell (`Object.defineProperty(r, key, ...)`), runs for a call whose receiver's type admits
 *   the object's: such a call names a member of that type, or of the prototype.
 * Then fragments of X that include F are spread the same ways in turn. The walk starts at
 * M: every module importing it is analysed, and those its analysed modules hand functions
 * to; a module whose fragments include one already found is followed up the same way, and
 * its `feeds` with it; an operation of an analysed module that includes one is an answer.
 * A script, or a module declaring globals, is seen by every module without an import, and such
 * a write onto an object whose type names no member by a call of any member: a walk that
 * reaches one, or a project whose imports could not be resolved, analyses the whole project
 * instead, and says so (`questionScope`).
 */
import { ANY_MEMBER, PROTOTYPE } from '../analysis/analyze-tables.ts';
import { type ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import type { Ast } from '../checker/backend.ts';
import { isIdentifierName, tokenize } from '../project/callers.ts';
import type { Compiler } from '../compiler/compiler.ts';
import type { LinkedOperation } from '../compiler/compiler-types.ts';
import type { FragmentIR, OperationIR, SelectionSet } from '../ir.ts';

/** How a question was answered: by the modules that can reach what it is about, or by the whole project. */
export type QuestionScope = 'callers' | 'project';

interface State {
  /** Answer every question from the whole project (to compare both ways). */
  project: boolean;
  /** Whether a question since the last `resetQuestionScope` analysed the whole project, and why. */
  fellBack: string | undefined;
  including: Map<string, readonly LinkedOperation[]>;
  order: Map<string, number> | undefined;
  /**
   * Fragments a held whole check answered for without a walk: the walk runs when the scope is asked
   * (`questionScope`), so that the label says what the code needs, not what the process computed before.
   */
  unwalked: Map<string, readonly { name: string; file: string }[]>;
}

const states = new WeakMap<object, State>();

function stateOf(compiler: Compiler): State {
  let state = states.get(compiler);
  if (!state) states.set(compiler, (state = { project: false, fellBack: undefined, including: new Map(), order: undefined, unwalked: new Map() }));
  return state;
}

/** Answer every question of this compiler from the whole project, as before these walks (to compare the two). */
export function answerFromProject(compiler: Compiler, project = true): void {
  const state = stateOf(compiler);
  state.project = project;
  state.including.clear();
}

/** Whether this compiler answers every question from the whole project (`answerFromProject`). */
export function answersFromProject(compiler: Compiler): boolean {
  return stateOf(compiler).project;
}

/**
 * `project` when a question asked since the last reset needed the whole project: the same
 * whether the compiler held a whole check that answered it or walked up from its modules.
 */
export function questionScope(compiler: Compiler): QuestionScope {
  const state = settled(compiler);
  return state.project || state.fellBack ? 'project' : 'callers';
}

/** Why the last questions needed the whole project, if they did. */
export function projectReason(compiler: Compiler): string | undefined {
  return settled(compiler).fellBack;
}

/** The state, with the walks a held whole check answered without run for whether they are complete. */
function settled(compiler: Compiler): State {
  const state = stateOf(compiler);
  // A walk that cannot be complete notes why (`noteProjectScope`); one that can, nothing.
  for (const fragments of state.unwalked.values()) {
    if (state.project || state.fellBack) break;
    walk(compiler, fragments);
  }
  state.unwalked.clear();
  return state;
}

/**
 * Drops what the walks found (`operationsIncluding`, the project order): it holds for the
 * program it was found in, and the compiler binds another after each update (a build session
 * asks again after an edit, without starting a new question).
 */
export function forgetWalks(compiler: object): void {
  const state = states.get(compiler);
  if (!state) return;
  state.including.clear();
  state.order = undefined;
  state.unwalked.clear();
}

/** Starts counting a new question (a command run on a compiler that answered others before). */
export function resetQuestionScope(compiler: Compiler): void {
  const state = stateOf(compiler);
  state.fellBack = undefined;
  forgetWalks(compiler);
}

/** Records that a question analysed (part of) the whole project instead of what it is about, and why. */
export function noteProjectScope(compiler: Compiler, reason: string): void {
  const state = stateOf(compiler);
  state.fellBack ??= reason;
}

/** Operations in the order `Compiler.check()` lists them: by module, as the program lists its files, then as each module starts them. */
export function inProjectOrder(compiler: Compiler, operations: readonly LinkedOperation[]): LinkedOperation[] {
  const state = stateOf(compiler);
  if (!state.order) state.order = new Map(compiler.sourceFiles().map((file, index) => [file, index]));
  const order = state.order;
  const rank = (file: string): number => {
    const known = order.get(file);
    if (known !== undefined) return known;
    // A module the program spells differently (a symlink): where the first file whose analysis it is stands.
    const files = compiler.sourceFiles();
    const index = files.findIndex((candidate) => compiler.sourceFileOf(candidate)?.fileName === file);
    order.set(file, index < 0 ? files.length : index);
    return order.get(file)!;
  };
  const within = (operation: LinkedOperation) =>
    compiler.analyze(operation.file)?.operations.findIndex((candidate) => candidate.name === operation.name) ?? 0;
  return [...new Set(operations)]
    .map((operation) => ({ operation, file: rank(operation.file), at: within(operation) }))
    .sort((a, b) => a.file - b.file || a.at - b.at)
    .map(({ operation }) => operation);
}

// ---------------------------------------------------------------------------
// Operations by name
// ---------------------------------------------------------------------------

/**
 * Whether a module may name a function by a computed key its text need not spell, a
 * constant of another module (`{ [key]: fn }`, `[KEY]() {}`, `get [key]()`,
 * `[(key)]() {}`, `[keys[0]]: fn`, `` [`${prefix}Name`]: fn ``, after a comment or a
 * decorator): a computed property name of its syntax tree whose expression is not one
 * literal. A key written as one literal (`['cb']`, `[2]`) is in the text, or made of digits
 * (`{ 0x1: fn }` is "1"); an index signature (`[key: string]: T`), an array type
 * (`{ todo: Todo }[]`), a list destructured (`[first] = list`) and a computed key read out
 * of an object (`const { [key]: value } = object`) name nothing. Asked of the tree the
 * program already holds (the caller index keeps every module's), once per source file:
 * its text could not tell an array type or a destructuring from a computed key.
 */
export function computesNames(compiler: Compiler, source: Ast.SourceFile): boolean {
  let known = computedNames.get(source);
  if (known === undefined) {
    known = hasComputedName(source, compiler.backend.ast);
    computedNames.set(source, known);
  }
  return known;
}

/** Per source file of a program (an edit makes a new one). */
const computedNames = new WeakMap<object, boolean>();

function hasComputedName(source: Ast.SourceFile, ast: typeof Ast): boolean {
  const k = ast.SyntaxKind;
  const literal = new Set<number>([k.StringLiteral, k.NumericLiteral, k.NoSubstitutionTemplateLiteral]);
  let found = false;
  const visit = (node: Ast.Node): void => {
    if (found) return;
    if (node.kind === k.ComputedPropertyName) {
      const { expression } = node as Ast.ComputedPropertyName;
      // Read out of an object (a binding pattern's key), not a name given to a value.
      if (!literal.has(expression.kind) && node.parent?.kind !== k.BindingElement) found = true;
      return;
    }
    node.forEachChild(visit);
  };
  source.forEachChild(visit);
  return found;
}

const graphqlName = (text: string): string => {
  const name = text.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(name) ? `_${name}` : name;
};

/**
 * What can follow what in an operation's name (`ModuleAnalysis.createOperation`):
 *
 *   module ( _ name )? ( Query | PagesQuery | _ binding Query | _ binding PagesQuery | _ field Mutation | _ field Subscription ) ordinal?
 *
 * `name` is the function's (tokens of the module joined by `_`: an identifier, the text of
 * a string key, `Class_method`), `binding` and `field` one token (a field may be one of the
 * schema's), `ordinal` digits. A symbol is a fixed text or `token` (one of the module's).
 */
type Symbol = { text: string } | 'token' | 'digits';
const GRAMMAR: readonly [from: number, symbol: Symbol | 'module', to: number][] = [
  [0, 'module', 1],
  [1, { text: '_' }, 2],
  [2, 'token', 3],
  [3, { text: '_' }, 2],
  [1, { text: 'Query' }, 9],
  [3, { text: 'Query' }, 9],
  [1, { text: 'PagesQuery' }, 9],
  [3, { text: 'PagesQuery' }, 9],
  [1, { text: '_' }, 6],
  [3, { text: '_' }, 6],
  [6, 'token', 7],
  [7, { text: 'Query' }, 9],
  [7, { text: 'PagesQuery' }, 9],
  [7, { text: 'Mutation' }, 9],
  [7, { text: 'Subscription' }, 9],
  [9, 'digits', 10],
];
const ENDS = new Set([9, 10]);

interface Tokens {
  has(text: string): boolean;
  [Symbol.iterator](): Iterator<string>;
}

/**
 * Whether `name` is part of (with `exact`: is) a name the grammar makes with this module's
 * name and tokens. `tokens` are the module's tokens as GraphQL names (and the schema's
 * mutation and subscription fields).
 */
function nameable(name: string, module: string, tokens: Tokens, exact: boolean): boolean {
  const n = name.length;
  // A token here may start with digits (`'3d'` is `_3d`).
  const isToken = (text: string) => tokens.has(text) || (/^\d/.test(text) && (/^\d+$/.test(text) || tokens.has(text.replace(/^\d+/, ''))));
  // reached[state] holds the offsets of the name reached at that state.
  const reached = Array.from({ length: 11 }, () => new Set<number>());
  const work: [state: number, at: number][] = [];
  const reach = (state: number, at: number) => {
    if (reached[state]!.has(at)) return;
    reached[state]!.add(at);
    work.push([state, at]);
  };
  // Where the name may start and end inside a symbol's text: the offsets the name's start is
  // the end of a longer text at, and the offsets whose rest is the start of one.
  const inside = new Map<string, { heads: Set<number>; tails: Set<number> }>();
  const insideOf = (key: string) => inside.get(key) ?? inside.set(key, { heads: new Set(), tails: new Set() }).get(key)!;
  // Whether the name is within the text, after noting where it may start and end inside it.
  const scan = (text: string, key: string) => {
    if (text.includes(name)) return true;
    const { heads, tails } = insideOf(key);
    for (let i = Math.max(1, text.length - n + 1); i < text.length; i++) if (text.charCodeAt(i) === name.charCodeAt(0) && name.startsWith(text.slice(i))) heads.add(text.length - i);
    for (let at = Math.max(1, n - text.length + 1); at < n; at++) if (name.charCodeAt(at) === text.charCodeAt(0) && text.startsWith(name.slice(at))) tails.add(at);
    return false;
  };
  const keyOf = (symbol: Symbol | 'module') => (symbol === 'module' ? 'module' : typeof symbol === 'object' ? symbol.text : symbol);
  if (exact) reach(0, 0);
  else {
    // Within one symbol, or starting inside one.
    if (/^\d+$/.test(name) || scan(module, 'module') || GRAMMAR.some(([, symbol]) => typeof symbol === 'object' && scan(symbol.text, symbol.text))) return true;
    for (const token of tokens) if (scan(token, 'token')) return true;
    for (let state = 0; state < 11; state++) reach(state, 0);
    for (const [, symbol, to] of GRAMMAR) {
      if (symbol === 'digits') for (let end = 1; end < n && /\d/.test(name[end - 1]!); end++) reach(to, end);
      else for (const end of insideOf(keyOf(symbol)).heads) reach(to, end);
    }
  }
  while (work.length) {
    const [from, at] = work.pop()!;
    for (const [state, symbol, to] of GRAMMAR) {
      if (state !== from) continue;
      if (symbol === 'token' || symbol === 'digits') {
        for (let end = at + 1; end <= n; end++) {
          const part = name.slice(at, end);
          if (symbol === 'digits' ? /^\d+$/.test(part) : isToken(part)) reach(to, end);
        }
      } else {
        const text = symbol === 'module' ? module : symbol.text;
        if (name.startsWith(text, at)) reach(to, at + text.length);
      }
    }
  }
  if (exact) return [...ENDS].some((state) => reached[state]!.has(n));
  for (const state of reached) if (state.has(n)) return true;
  // Ending inside a symbol: the rest of the name is the start of its text.
  for (const [from, symbol] of GRAMMAR) {
    for (const at of reached[from]!) {
      if (symbol === 'digits' ? /^\d+$/.test(name.slice(at)) : insideOf(keyOf(symbol)).tails.has(at)) return true;
    }
  }
  return false;
}

/** Per compiler: the schema's mutation and subscription fields as GraphQL names (a field of an executor call need not be in the module's text). */
const executorFields = new WeakMap<Compiler, readonly string[]>();

/**
 * Whether a module may start an operation whose name contains one of `names` (is one of
 * them, with `exact`): a superset, decided on its text (see the top of this file).
 */
export function mayNameOperation(compiler: Compiler, file: string, names: readonly string[], exact = false): boolean {
  let fields = executorFields.get(compiler);
  if (!fields) {
    fields = [compiler.schema.mutationType, compiler.schema.subscriptionType].flatMap((type) => {
      const found = type ? compiler.schema.schema.getType(type) : undefined;
      return found && 'getFields' in found ? Object.keys((found as { getFields(): Record<string, unknown> }).getFields()).map(graphqlName) : [];
    });
    executorFields.set(compiler, fields);
  }
  const indexed = compiler.callerIndexOfProgram().textOf(file);
  const source = indexed?.source ?? compiler.sourceFileOf(file);
  if (source === undefined) return true;
  const text = source.text;
  if (computesNames(compiler, source)) return true;
  const module = compiler.moduleNameFor(file);
  // Names are made of the module's names, each character GraphQL does not allow written `_`.
  const own = indexed?.tokens ?? tokenize(text);
  const renamed = new Set(fields);
  for (const token of own) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(token)) renamed.add(graphqlName(token).replace(/^_(?=\d)/, ''));
  const tokens: Tokens = {
    has: (token) => own.has(token) || renamed.has(token),
    *[Symbol.iterator]() {
      yield* own;
      yield* renamed;
    },
  };
  return names.some((name) => nameable(name, module, tokens, exact));
}

/** The modules that may start an operation whose name contains one of `names` (see `mayNameOperation`), in the order of the program's files. */
export function modulesNamingOperations(compiler: Compiler, names: readonly string[], exact = false): string[] {
  return compiler.sourceFiles().filter((file) => mayNameOperation(compiler, file, names, exact));
}

/**
 * The operations whose name contains one of `names` (is one of them, with `exact`), linked,
 * in project order; undefined when no module the text allows has one (the caller decides
 * whether to look in the whole project).
 */
export function operationsNamed(compiler: Compiler, names: readonly string[], exact = false): LinkedOperation[] | undefined {
  const matches = (operation: { name: string }) => names.some((name) => (exact ? operation.name === name : operation.name.includes(name)));
  if (answersFromProject(compiler)) return inProjectOrder(compiler, compiler.check().operations.filter(matches));
  const found: LinkedOperation[] = [];
  const seen = new Set<ModuleAnalysis>();
  for (const file of modulesNamingOperations(compiler, names, exact)) {
    const analysis = compiler.analyze(file);
    if (!analysis || seen.has(analysis)) continue;
    seen.add(analysis);
    for (const operation of analysis.operations) if (matches(operation)) found.push(compiler.link(operation));
  }
  // A feed read again by each parent's path is never sent (`CheckResult.unsent`).
  const sent = found.filter((operation) => !operation.derived);
  return sent.length ? inProjectOrder(compiler, sent) : undefined;
}

/**
 * The modules that may have a function of this name (`ModuleAnalysis.functionName`: its own
 * name, the variable or property it is assigned to, `Class_method`, the module's name for a
 * default export), in the order of the program's files: a superset, decided on their text.
 */
export function modulesNamingFunction(compiler: Compiler, name: string): string[] {
  const sources = compiler.sourceFiles();
  // A function without a name is named so in every module that has one.
  if (answersFromProject(compiler) || name === '(anonymous)') return sources;
  const index = compiler.callerIndexOfProgram();
  const found = new Set<string>(index.filesContaining(name));
  // `Class_method`: a class name and a member name, each in the text.
  for (let at = name.indexOf('_'); at > 0 && at < name.length - 1; at = name.indexOf('_', at + 1)) {
    const both = new Set(index.filesContaining(name.slice(0, at)));
    for (const file of index.filesContaining(name.slice(at + 1))) if (both.has(file)) found.add(file);
  }
  // `Component_Context_value` and its `_2` (a function written as the value of a context
  // provider, named after the component providing it): each part in the text, but for a count.
  const parts = name.split('_').filter((part) => part && !/^\d+$/.test(part));
  if (parts.length > 1) {
    let every: Set<string> | undefined;
    for (const part of parts) {
      const files = new Set(index.filesContaining(part));
      every = every ? new Set([...every].filter((file) => files.has(file))) : files;
    }
    for (const file of every ?? []) found.add(file);
  }
  // A number names a property (`{ 0x1: fn }` is "1") the text need not spell.
  const numeric = /^\d+$/.test(name);
  return sources.filter((file) => {
    if (numeric || found.has(file) || compiler.moduleNameFor(file) === name) return true;
    const source = index.textOf(file)?.source ?? compiler.sourceFileOf(file);
    return source === undefined || computesNames(compiler, source);
  });
}

// ---------------------------------------------------------------------------
// Operations including fragments
// ---------------------------------------------------------------------------

const keyOf = (fragment: { name: string; file: string }) => `${fragment.name}\u0000${fragment.file}`;

/** Whether a selection set spreads one of the fragments, outside of other fragments. */
function spreadsOne(set: SelectionSet, targets: ReadonlySet<string>): boolean {
  for (const spread of set.spreads.values()) if (targets.has(keyOf(spread))) return true;
  for (const field of set.fields.values()) if (field.set && spreadsOne(field.set, targets)) return true;
  for (const inline of set.inline.values()) if (spreadsOne(inline, targets)) return true;
  return false;
}

/**
 * Every operation that may include one of these fragments (spread or merged, at any depth),
 * linked, in project order: a superset of those that do, which the caller narrows. Found by
 * walking up from their modules (see the top of this file), or in the whole project.
 */
export function operationsIncluding(compiler: Compiler, fragments: readonly { name: string; file: string }[]): readonly LinkedOperation[] {
  const state = stateOf(compiler);
  if (!fragments.length) return [];
  // The whole check held for this snapshot, when there is one: checking again re-reads every module's diagnostics.
  if (state.project) return (compiler.checkedWhole() ?? compiler.check()).operations;
  // After a whole check of this snapshot every operation is linked, and says which modules' fragments it is made of:
  // no walk (which asks each module it reaches the names its functions are written under), a filter of those.
  // Not for a test module's fragments: an app operation leaves those out of its fragments and dependencies, and
  // only names the ones it spreads itself (`leftOut`), not what they spread in turn. The walk finds them.
  const whole = compiler.checkedWhole();
  if (whole && !fragments.some((fragment) => compiler.isTest(fragment.file))) {
    state.unwalked.set(fragments.map(keyOf).sort().join('\u0001'), fragments);
    const files = new Set(fragments.map((fragment) => fragment.file));
    return inProjectOrder(compiler, whole.operations.filter((operation) => !operation.derived &&
      (files.has(operation.file) || operation.dependencies.some((file) => files.has(file)) || operation.fragments.some((fragment) => files.has(fragment.file)))));
  }
  const key = fragments.map(keyOf).sort().join('\u0001');
  const known = state.including.get(key);
  if (known) return known;
  const walked = walk(compiler, fragments);
  const operations = walked
    ? inProjectOrder(compiler, walked.map((operation) => compiler.link(operation)).filter((operation) => !operation.derived))
    : compiler.check().operations;
  state.including.set(key, operations);
  return operations;
}

/** The operations of the modules a walk up from the fragments reaches that include one; undefined when the walk cannot be complete. */
function walk(compiler: Compiler, fragments: readonly { name: string; file: string }[]): OperationIR[] | undefined {
  const index = compiler.callerIndexOfProgram();
  const globals = new Set(index.globalFiles());
  const targets = new Set(fragments.map(keyOf));
  const queued = new Set<string>();
  const queue: string[] = [];
  const examined = new Map<string, ModuleAnalysis>();
  const active = new Set<string>();
  let incomplete: string | undefined;
  const enqueue = (file: string) => {
    if (queued.has(file)) return;
    queued.add(file);
    queue.push(file);
  };
  // A module whose fragments include one of the targets: whatever spreads or merges them.
  const activate = (analysis: ModuleAnalysis) => {
    if (active.has(analysis.file)) return;
    active.add(analysis.file);
    if (globals.has(analysis.file)) incomplete ??= `${analysis.file} declares globals, which any module can use without importing it`;
    if (index.importsOf(analysis.file) === undefined) incomplete ??= 'the imports of the project could not be resolved';
    for (const importer of compiler.importersOf([analysis.file])) {
      // A module that declares globals passes on what it names to modules that do not import it.
      if (globals.has(importer)) incomplete ??= `${importer} declares globals and imports ${analysis.file}`;
      enqueue(importer);
    }
    for (const file of analysis.feeds) enqueue(file);
  };
  for (const fragment of fragments) enqueue(fragment.file);
  const startFiles = new Set(fragments.map((fragment) => fragment.file));

  let changed = true;
  while (!incomplete && (queue.length || changed)) {
    while (queue.length && !incomplete) {
      const analysis = compiler.analyze(queue.shift()!);
      if (!analysis || examined.has(analysis.file)) continue;
      examined.set(analysis.file, analysis);
      if (startFiles.has(analysis.file)) activate(analysis);
      // Modules this one passes functions to that call them with schema data, or that may
      // run them through a context or a member of the same name.
      for (const file of analysis.callbackFeeds) enqueue(file);
      for (const context of analysis.providedFunctionContexts()) {
        for (const reader of compiler.contextReadersOf(context)) enqueue(reader.file);
      }
      for (const name of analysis.functionMemberNames()) {
        // A prototype set, or a member written under a name the compiler cannot tell, onto an object whose type
        // names no member (or is `any`): a call of any member may run it, and no text names its callers.
        if (name === ANY_MEMBER || name === PROTOTYPE) {
          incomplete ??= `${analysis.file} ${name === PROTOTYPE ? 'sets the prototype of an object' : 'writes a member under a name it is given'}, which a call of any member may run`;
          break;
        }
        for (const file of isIdentifierName(name) ? index.filesWith(name) : index.filesContaining(name)) enqueue(file);
      }
    }
    changed = false;
    for (const analysis of examined.values()) {
      for (const fragment of analysis.fragments.values()) {
        if (targets.has(keyOf(fragment)) || !spreadsOne(fragment.set, targets)) continue;
        targets.add(keyOf(fragment));
        changed = true;
        activate(analysis);
      }
    }
  }
  if (incomplete) {
    noteProjectScope(compiler, incomplete);
    return undefined;
  }
  const out: OperationIR[] = [];
  for (const analysis of examined.values()) {
    for (const operation of analysis.operations) if (spreadsOne(operation.set, targets)) out.push(operation);
  }
  return out;
}

/** The fragments of a module, for `operationsIncluding` of all of them. */
export function fragmentsOf(compiler: Compiler, file: string): FragmentIR[] {
  return [...(compiler.analyze(file)?.fragments.values() ?? [])];
}
