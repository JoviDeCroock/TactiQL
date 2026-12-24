/**
 * The backstop of a whole check: reads of schema data that land in no operation although the code uses the function
 * they are in (TACTIQL1020).
 *
 * Every read of schema data lands in the selection of an operation, or in a fragment of the function it is in, which
 * the places that hand the function data spread. A function handed on in a way the compiler does not follow back to
 * the data (a wrapper whose rest parameter spreads into the call, a registry of handlers, an object of callbacks
 * called by key) gets a fragment nothing spreads: its reads are in no document, and nothing said so. The analysis
 * says most such hand-overs where they happen; this finds the rest from the other end, once every operation is
 * linked: a fragment no operation includes and no fragment spreads, of a function the code hands on as a value.
 *
 * What only is not used yet stays quiet: a function nobody refers to, an exported component or helper nobody renders
 * or calls, and whatever is spread only inside such code (a followed hand-over exists; its owner is merely not
 * rendered). So does a test's code, and a function where another error is already said.
 */
import type { Ast } from '../checker/backend.ts';
import type { Compiler } from '../compiler/compiler.ts';
import type { LinkedOperation } from '../compiler/compiler-types.ts';
import type { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import type { ReadProvenance } from '../analysis/analysis-results.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import type { FragmentIR, RootIR } from '../ir.ts';
import { walkSelectionSets } from '../ir.ts';

const keyOf = (fragment: { file: string; name: string }) => `${fragment.file}\0${fragment.name}`;

/** How a function is handed on: the words of the message, and the expression that holds it at the top. */
interface HandedOn {
  /** `wrap(...)`, `an object handed to formatAll(...)`, `the prop onPick of <Row>`. */
  readonly to: string;
  /** The outermost expression the function is part of (what is held, returned or passed). */
  readonly top: Ast.Node;
  /** The function it is handed to, as the call names it (`bus.on`, `useTodoStore`). */
  readonly callee?: Ast.Node | undefined;
  /**
   * The names on the way, which a refused call or read of the same thing names: what holds it (`inLoop` of
   * `const inLoop = [{ cell: (t) => ... }]`), the member it is (`cell`, also of `column.cell = f`), the function
   * that returns it, the function's own name.
   */
  readonly names: readonly string[];
  /** The const it is held in, once handed on (`text` of `const text = wrap(format)`). */
  readonly holder?: Ast.Identifier | undefined;
}

/** The members of a function that run it. */
const CALLS_IT: ReadonlySet<string> = new Set(['call', 'apply', 'bind']);

export function orphanReads(
  compiler: Compiler,
  analyses: readonly ModuleAnalysis[],
  operations: readonly LinkedOperation[],
  diagnostics: readonly Diagnostic[],
  /** Look for the uses of a function some query does include in these modules only. */
  usedIn?: ReadonlySet<string>,
): Diagnostic[] {
  const k = compiler.backend.ast.SyntaxKind;
  const byKey = new Map<string, { fragment: FragmentIR; analysis: ModuleAnalysis }>();
  for (const analysis of analyses) for (const fragment of analysis.fragments.values()) byKey.set(keyOf(fragment), { fragment, analysis });
  const byFile = new Map(analyses.map((analysis) => [analysis.file, analysis]));

  // What each fragment spreads, and who spreads it.
  const spreadsOf = new Map<string, Set<string>>();
  const spreadBy = new Map<string, Set<string>>();
  for (const [key, { fragment }] of byKey) {
    const out = new Set<string>();
    walkSelectionSets(fragment.set, (set) => { for (const spread of set.spreads.values()) out.add(keyOf(spread)); });
    spreadsOf.set(key, out);
    for (const child of out) {
      let by = spreadBy.get(child);
      if (!by) spreadBy.set(child, by = new Set());
      by.add(key);
    }
  }
  // What the operations include, merged or spread, and what those spread in turn.
  const reached = new Set<string>();
  const reach = (key: string) => {
    if (reached.has(key)) return;
    reached.add(key);
    for (const child of spreadsOf.get(key) ?? []) reach(child);
  };
  for (const operation of operations) for (const fragment of operation.fragments) reach(keyOf(fragment));
  for (const analysis of analyses) {
    for (const operation of analysis.operations) {
      walkSelectionSets(operation.set, (set) => { for (const spread of set.spreads.values()) reach(keyOf(spread)); });
    }
  }

  // A fragment no one spreads is a root of its own: code not used yet, unless its function is handed on as a value.
  // What such a root spreads is reached; what is reached from none is lost, and said at the root it is lost from.
  const origins: { key: string; handed: HandedOn; fn: Ast.Node }[] = [];
  for (const [key, { fragment, analysis }] of byKey) {
    if (reached.has(key) || spreadBy.get(key)?.size) continue;
    if (fragment.consumer || compiler.testOnly(fragment.file)) { reach(key); continue; }
    const fn = analysis.fragmentFunction(fragment);
    const owner = analysis.ownerOf(fragment);
    if (!fn || owner.readsFrom || !compiler.spreadable(fragment)) { reach(key); continue; }
    const handed = handedOn(compiler, analysis, fn);
    if (!handed) { reach(key); continue; }
    origins.push({ key, handed, fn });
  }

  const out: Diagnostic[] = elementReads(analyses);
  const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
  const errorsAt = new Map<string, Ast.Node[]>();
  /**
   * Whether another error already covers a function handed on, its hand-over or the data: an error inside the
   * function or inside what holds it, in what it is handed to, or in code connected to it by a name.
   */
  const said = (file: string, fn: Ast.Node, handed: HandedOn, own: readonly Ast.Node[]): boolean => {
    const sourceFile = compiler.sourceFileOf(file)!;
    const start = fn.getStart(sourceFile);
    const top = handed.top;
    const topFile = top.getSourceFile();
    if (errors.some((error) => (error.file === file && error.start >= start && error.start < fn.end) ||
      [error, ...error.related ?? []].some((at) => at.file === topFile.fileName && at.start >= top.getStart(topFile) && at.end <= top.end))) return true;
    // What it is handed to keeps the data in a way already refused (a store given query data: TACTIQL1001 at the store).
    // So is what it is handed to when that is declared in the project, in this module or one it imports (`register` of
    // `import { register } from './registry'`), with the class of an instance it is a method of (`bus.on` of
    // `const bus = new Bus()`).
    const kept = handed.callee ? calleeDeclarations(compiler, handed.callee) : [];
    if (kept.some((statement) => errors.some((error) => [error, ...error.related ?? []].some((at) => at.file === statement.getSourceFile().fileName && at.start >= statement.pos && at.start < statement.end)))) return true;
    // An error in code this function's statement of the module is connected to by a name, either way: a call refused
    // where the data is handed to what holds it (`inLoop.map((column) => column.cell(todo))`: TACTIQL1055), a call of
    // the component it is written in refused, a value refused that the function's component hands on.
    const files = connectedFiles(compiler, file);
    const at = errorStatements(compiler, errors, files, errorsAt);
    // What it is handed to keeps it in a name of its module (`renderers.push(f)` of `register`): a refused call of what
    // that name holds names it.
    const keptIn = kept.flatMap((statement) => {
      const declared = new Set(statement.getSourceFile().statements.flatMap((each) => each === statement ? [] : declaredNames(compiler, each)));
      return namesIn(compiler, statement).filter((name) => declared.has(name));
    });
    // A name its own statement binds (`const names = useStore(...)`) is no other statement's, where it is not also a
    // member's: a `const names` or a `page.names` beside another error is something else.
    const local = new Set(own.flatMap((statement) => [...boundWithin(compiler, statement)]));
    const meant = new Set(own.flatMap((statement) => namesIn(compiler, statement, local)));
    // (Not the name of a package it is handed to, `R` of `R.filter(...)`: every other call of the package names that.)
    const callee = handed.callee && leftmost(compiler, handed.callee);
    const ofPackage = callee !== undefined && importedFromPackage(compiler, handed.callee!.getSourceFile(), callee);
    const names = [...handed.names.filter((name) => !ofPackage || name !== callee), !ofPackage && callee, ...ownNames(compiler, own), ...keptIn]
      .filter((name): name is string => !!name && !(local.has(name) && !meant.has(name)));
    if (own.some((statement) => at.statements.has(statement)) || names.some((name) => at.names.has(name)) ||
      own.some((statement) => namesIn(compiler, statement).some((name) => at.declared.has(name)))) return true;
    // An error in a connected module that names what it is handed to (`"chooseSecond(depth - 1)"`: TACTIQL1055).
    // (Not where the statement it is in binds the name itself: the parameter `table` of a function that fills records.)
    return errors.some((error) => files.has(error.file) && names.some((name) => new RegExp(`"${name}\\b`).test(error.message) &&
      !boundWithin(compiler, statementAt(compiler, error)).has(name)));
  };
  const advice = (name: string | undefined, plain: string | undefined) =>
    (name ? `Call "${name}" by its name where the data is, or write its reads there` : 'Hold it in a const and call that by its name where the data is, or write its reads there') +
    (plain ? `; or type its parameter as the plain values it reads (${plain}), which selects them where the data is handed to it` : '');

  for (const { key, handed, fn } of origins) {
    const { fragment, analysis } = byKey.get(key)!;
    // The first read lost, in this fragment or in what it spreads that nothing else reaches.
    const read = firstRead(compiler, byKey, spreadsOf, reached, key, selectedWhereImported(compiler, byFile, fragment.file, handed.names));
    if (!read) continue;
    if (said(fragment.file, fn, handed, [topStatement(compiler, fn)])) continue;
    const name = functionLabel(compiler, fn);
    const plain = read.own && plainSelects(compiler, fn) ? plainType(compiler, analysis.sourceText, read.reads) : undefined;
    const subject = name ? `"${name}"` : 'This function';
    const it = name ? `"${name}"` : 'it';
    out.push(analysis.diagnostic('error', codes.orphanReads, fn.getStart(compiler.sourceFileOf(fragment.file)!), fn.end,
      `${subject} reads ${read.text}, which no query selects: ${it} is handed to ${handed.to}, and the compiler does not follow that to the data ` +
      `${it} is called with, so ${read.text} would be undefined there. ` + advice(name, plain), { recipe: 'call-by-name' }));
  }

  // A function some query does include, because it is called by its name somewhere, and handed on elsewhere in a way
  // the compiler does not follow (`const text = wrap(format)` beside `format(todo)`): its reads are selected where it
  // is called by name, not where it is handed on. Said at the hand-over, when that is in a function whose own queries
  // and fragments (where the data it is handed comes from) neither include its fragment nor select what it reads.
  const rootsOf = new Map<ModuleAnalysis, Map<Ast.Node, FragmentIR[]>>();
  const fragmentsAt = (analysis: ModuleAnalysis) => {
    let map = rootsOf.get(analysis);
    if (!map) {
      rootsOf.set(analysis, map = new Map());
      for (const fragment of analysis.fragments.values()) {
        const fn = analysis.fragmentFunction(fragment);
        if (fn) map.set(fn, [...map.get(fn) ?? [], fragment]);
      }
    }
    return map;
  };
  for (const [key, { fragment, analysis }] of byKey) {
    if (!reached.has(key) || fragment.consumer || compiler.testOnly(fragment.file)) continue;
    if (origins.some((origin) => origin.key === key)) continue;
    const fn = analysis.fragmentFunction(fragment);
    if (!fn || analysis.ownerOf(fragment).readsFrom || !compiler.spreadable(fragment)) continue;
    const declared = declaredName(compiler, fn);
    if (!declared || (fn.kind !== k.FunctionDeclaration && fn.parent?.kind !== k.VariableDeclaration)) continue;
    // Spread somewhere other than at a call of it by name: a hand-over the compiler follows, which may be this one.
    const followedElsewhere: RootIR[] = [];
    for (const each of byFile.values()) {
      for (const root of [...each.operations, ...each.fragments.values()]) {
        walkSelectionSets(root.set, (set) => {
          for (const spread of set.spreads.values()) {
            if (keyOf(spread) === key && !calledByName(compiler, each.file, spread, declared.text)) followedElsewhere.push(root);
          }
        });
      }
    }
    for (const use of valueUses(compiler, compiler.sourceFileOf(fragment.file)!, declared, usedIn)) {
      if (use.pos >= fn.pos && use.end <= fn.end) continue;
      const handed = walkUp(compiler, use);
      if (!handed) continue;
      const useFile = use.getSourceFile();
      const useAnalysis = byFile.get(useFile.fileName);
      if (!useAnalysis) continue;
      // The queries and fragments of the functions the hand-over is in; for a hand-over held in a const of the module
      // (`const text = wrap(format)` at the top), of the functions that use the const.
      const roots: RootIR[] = [];
      const fragmentsOfFns = fragmentsAt(useAnalysis);
      const around = (at: Ast.Node) => {
        for (let node: Ast.Node | undefined = at.parent; node; node = node.parent) {
          if (!isFunction(compiler, node)) continue;
          for (const root of fragmentsOfFns.get(node) ?? []) if (!roots.includes(root)) roots.push(root);
          for (const operation of useAnalysis.operations) if (operation.start >= node.pos && operation.start < node.end && !roots.includes(operation)) roots.push(operation);
        }
      };
      around(use);
      if (!roots.length && handed.holder && topStatement(compiler, handed.holder) === topStatement(compiler, use) && !exported(compiler, handed.holder)) {
        for (const each of identifiersNamed(compiler, useFile, handed.holder.text)) if (each !== handed.holder) around(each);
      }
      if (!roots.length) continue;
      if (followedElsewhere.some((root) => !roots.includes(root))) continue;
      // Reached from them: followed here.
      const fromHere = new Set<string>();
      const add = (each: string) => {
        if (fromHere.has(each)) return;
        fromHere.add(each);
        for (const child of spreadsOf.get(each) ?? []) add(child);
      };
      for (const root of roots) {
        if (root.kind === 'fragment') add(keyOf(root));
        else walkSelectionSets(root.set, (set) => { for (const spread of set.spreads.values()) add(keyOf(spread)); });
      }
      if (fromHere.has(key)) continue;
      const here = (land: { root: RootIR }) => roots.includes(land.root) || (land.root.kind === 'fragment' && fromHere.has(keyOf(land.root)));
      const landedHere = new Set(analysis.readsIn(fn.pos, fn.end).flatMap((read) => read.lands.filter(here).map((land) => land.field)));
      const lost = analysis.readsOf(fragment).filter((read) => read.field && !read.untraced && read.field !== '__typename' &&
        !read.lands.some(here) && !landedHere.has(read.field) && !read.lands.every((land) => compiler.keyFieldsOf(land.set.type).includes(read.field!)))
        .sort((a, b) => a.start - b.start || b.end - a.end);
      if (!lost[0]) continue;
      if (said(fragment.file, fn, handed, [topStatement(compiler, fn), topStatement(compiler, use)])) continue;
      const text = `"${analysis.sourceText.slice(lost[0].start, lost[0].end)}"`;
      const name = declared.text;
      out.push(useAnalysis.diagnostic('error', codes.orphanReads, use.getStart(useFile), use.end,
        `"${name}" is handed to ${handed.to} here, and the compiler does not follow that to the data it is called with: what "${name}" reads ` +
        `(${text}) is selected where it is called by its name, not here, so ${text} would be undefined. ` +
        advice(name, plainSelects(compiler, use) ? plainType(compiler, analysis.sourceText, lost) : undefined), { recipe: 'call-by-name' }));
    }
  }
  return out;
}

/** The first read (`t.details.summary`) of a fragment, or of those it spreads that nothing reaches. */
function firstRead(
  compiler: Compiler,
  byKey: ReadonlyMap<string, { fragment: FragmentIR; analysis: ModuleAnalysis }>,
  spreadsOf: ReadonlyMap<string, ReadonlySet<string>>,
  reached: ReadonlySet<string>,
  key: string,
  elsewhere: (read: ReadProvenance) => boolean,
  /** The fragments looked at already: `firstRead` passes it on as it goes into what a fragment spreads. */
  seen?: Set<string>,
): { text: string; own: boolean; reads: ReadProvenance[] } | undefined {
  seen ??= new Set();
  if (seen.has(key)) return undefined;
  seen.add(key);
  const entry = byKey.get(key);
  if (!entry) return undefined;
  // The longest read at the first place one starts (`t.author.status`, not `t.author`).
  // A read that lands somewhere reached as well (a library's callback merged into the data it is given) is not lost,
  // nor one whose field the compiler selects where the function is followed as what is done with the data (a table's
  // column read through its parameter: `todo` of `(todo) => todo.done` lands `done` in the query).
  const landed = (land: { root: { kind: string; file: string; name: string } }) => land.root.kind === 'operation' || reached.has(keyOf(land.root));
  const fn = entry.analysis.fragmentFunction(entry.fragment);
  const otherwise = new Set(fn ? entry.analysis.readsIn(fn.pos, fn.end).flatMap((read) => read.lands.filter(landed).map((land) => land.field)) : []);
  // Nor a field every selection of its type has (`id`, `__typename`).
  const always = (read: { field: string | undefined; lands: readonly { set: { type: string } }[] }) => read.field === '__typename' ||
    read.lands.every((land) => compiler.keyFieldsOf(land.set.type).includes(read.field!));
  const reads = entry.analysis.readsOf(entry.fragment).filter((read) => read.field && !read.untraced &&
    !read.lands.some(landed) && !otherwise.has(read.field) && !always(read) && !elsewhere(read))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const text = entry.analysis.sourceText;
  if (reads[0]) return { text: `"${text.slice(reads[0].start, reads[0].end)}"`, own: seen.size === 1, reads };
  for (const child of spreadsOf.get(key) ?? []) {
    if (reached.has(child)) continue;
    const found = firstRead(compiler, byKey, spreadsOf, reached, child, elsewhere, seen);
    if (found) return found;
  }
  return undefined;
}

/** Reads through the props of an element that another module gives its data (`children.map((tab) => tab.props.todo.text)`). */
function elementReads(analyses: readonly ModuleAnalysis[]): Diagnostic[] {
  let given: Set<string> | undefined;
  return analyses.flatMap((analysis) => {
    if (!analysis.readsElementProps()) return [];
    given ??= new Set(analyses.flatMap((each) => [...each.dataProps()]));
    return analysis.elementPropErrors(given);
  });
}

function functionLabel(compiler: Compiler, fn: Ast.Node): string | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  const named = (fn as Ast.FunctionDeclaration).name;
  if (named && (named.kind === k.Identifier || named.kind === k.StringLiteral)) return (named as Ast.Identifier).text;
  const parent = fn.parent;
  if (parent?.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).name.kind === k.Identifier) {
    return ((parent as Ast.VariableDeclaration).name as Ast.Identifier).text;
  }
  if (parent?.kind === k.PropertyAssignment) {
    const property = (parent as Ast.PropertyAssignment).name;
    if (property.kind === k.Identifier || property.kind === k.StringLiteral) return (property as Ast.Identifier).text;
  }
  return undefined;
}

/**
 * Whether typing a function's parameter with the plain values it reads would select them: it is handed straight to a
 * function of the project that takes it at a type made of a type parameter of its own that no other parameter names
 * (`wrap<A extends unknown[]>(f: (...args: A) => R)`, `debounce<F>(f: F, ms: number)`), so that type comes from the
 * function, and the data meets it where what the wrapper returns is called. Not where the place gives the parameter a
 * type of its own (a bus of `{ pick: Todo }`, a registry or an object of `(t: Todo) => string`): there what it reads is
 * read of that data again, whatever the function says.
 */
function plainSelects(compiler: Compiler, handed: Ast.Node): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  // (Through the objects and lists it is in, to the argument: `registry({ text: (t: Todo) => t.text })`.)
  let outer = handed;
  for (let parent = outer.parent; parent; parent = outer.parent) {
    if (parent.kind === k.PropertyAssignment && (parent as Ast.PropertyAssignment).initializer === outer) outer = parent.parent!;
    else if (parent.kind === k.ParenthesizedExpression || parent.kind === k.AsExpression || parent.kind === k.SatisfiesExpression ||
      parent.kind === k.ArrayLiteralExpression) outer = parent;
    else break;
  }
  const call = outer.parent;
  if (call?.kind !== k.CallExpression || (call as Ast.CallExpression).expression.kind !== k.Identifier) return false;
  const index = (call as Ast.CallExpression).arguments.indexOf(outer as Ast.Expression);
  const callee = (call as Ast.CallExpression).expression as Ast.Identifier;
  let declared: Ast.FunctionDeclaration | Ast.ArrowFunction | Ast.FunctionExpression | undefined;
  for (const statement of calleeDeclarations(compiler, callee)) {
    if (statement.kind === k.FunctionDeclaration && (statement as Ast.FunctionDeclaration).name?.text === callee.text) declared = statement as Ast.FunctionDeclaration;
    if (statement.kind !== k.VariableStatement) continue;
    for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
      const initializer = declaration.initializer;
      if (declaration.name.kind === k.Identifier && (declaration.name as Ast.Identifier).text === callee.text && initializer &&
        (initializer.kind === k.ArrowFunction || initializer.kind === k.FunctionExpression)) declared = initializer as Ast.ArrowFunction;
    }
  }
  const parameter = index >= 0 ? declared?.parameters[index] : undefined;
  if (!declared || !parameter?.type) return false;
  const names = new Set((declared.typeParameters ?? []).map((each) => each.name.text));
  const own = (type: Ast.TypeNode | undefined) => type?.kind === k.TypeReference && (type as Ast.TypeReferenceNode).typeName.kind === k.Identifier &&
    names.has(((type as Ast.TypeReferenceNode).typeName as Ast.Identifier).text) ? ((type as Ast.TypeReferenceNode).typeName as Ast.Identifier).text : undefined;
  // The type parameters it takes the function's parameters at: the whole function's (`f: F`), or a parameter's of a
  // function type in it (`f: (...args: A) => R`, `m: { [k: string]: (v: V) => string }`).
  const taken = new Set<string>();
  const bare = own(parameter.type);
  if (bare) taken.add(bare);
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.FunctionType || node.kind === k.MethodSignature || node.kind === k.CallSignature) {
      for (const each of (node as Ast.FunctionTypeNode).parameters) {
        const name = own(each.type);
        if (name) taken.add(name);
      }
    }
    node.forEachChild(visit);
  };
  visit(parameter.type);
  if (!taken.size) return false;
  const sourceFile = declared.getSourceFile();
  return [...taken].every((named) =>
    declared.parameters.every((other, at) => at === index || !other.type || !new RegExp(`\\b${named}\\b`).test(other.type.getText(sourceFile))));
}

/**
 * The plain type a function's parameter takes for its reads (`{ details: { summary: string } }` for
 * `t.details.summary`), when each is a chain of names from one parameter ending at a scalar; undefined otherwise.
 */
function plainType(compiler: Compiler, text: string, reads: readonly ReadProvenance[]): string | undefined {
  interface Node { children: Map<string, Node>; leaf?: string; nullable: boolean }
  const root: Node = { children: new Map(), nullable: false };
  let parameter: string | undefined;
  for (const read of reads) {
    const chain = /^([A-Za-z_$][\w$]*)((?:(?:\?\.|!\.|\.)[A-Za-z_$][\w$]*)+)!?$/.exec(text.slice(read.start, read.end));
    const land = read.lands[0];
    if (!chain || !land || !read.field) return undefined;
    if ((parameter ??= chain[1]) !== chain[1]) return undefined;
    const names = chain[2]!.split(/\?\.|!\.|\./).filter(Boolean);
    const field = compiler.schema.field(land.set.type, read.field);
    if (!field) return undefined;
    let type = field.type as { ofType?: unknown; name?: string; toString(): string };
    let nullable = true;
    if (type.toString().endsWith('!')) { nullable = false; type = type.ofType as typeof type; }
    const scalar = scalarText(compiler, type);
    let node = root;
    for (const [index, name] of names.entries()) {
      let child = node.children.get(name);
      if (!child) node.children.set(name, child = { children: new Map(), nullable: index === names.length - 1 ? nullable : false });
      node = child;
    }
    if (scalar) node.leaf = scalar;
  }
  const print = (node: Node): string | undefined => {
    if (!node.children.size) return node.leaf && (node.nullable ? `${node.leaf} | null` : node.leaf);
    const members: string[] = [];
    for (const [name, child] of node.children) {
      const printed = print(child);
      if (!printed) return undefined;
      members.push(`${name}: ${printed}`);
    }
    const object = `{ ${members.join('; ')} }`;
    return node.nullable ? `${object} | null` : object;
  };
  const printed = print(root);
  return printed && parameter ? `${parameter}: ${printed}` : undefined;
}

/** The TypeScript of a scalar or enum type of the schema, a list of one; undefined for an object. */
function scalarText(compiler: Compiler, type: { ofType?: unknown; name?: string; toString(): string }): string | undefined {
  const text = type.toString();
  if (text.startsWith('[')) return undefined;
  const name = type.name ?? text;
  if (name === 'String' || name === 'ID') return 'string';
  if (name === 'Int' || name === 'Float') return 'number';
  if (name === 'Boolean') return 'boolean';
  const named = compiler.schema.schema.getType(name);
  if (named && 'getValues' in named) return 'string';
  if (named && !('getFields' in named)) return Object.hasOwn(compiler.config.scalars, name) ? compiler.config.scalars[name] : 'unknown';
  return undefined;
}

/**
 * How a function is handed on as a value, or undefined when it is not: a declaration or a const nobody refers to but
 * by calling it, or what holds it (a const, an export) nobody refers to at all.
 */
function handedOn(compiler: Compiler, analysis: ModuleAnalysis, fn: Ast.Node): HandedOn | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  const sourceFile = compiler.sourceFileOf(analysis.file)!;
  // A function written as a declaration, or as the value of a const: handed on where its name is used as a value.
  const declared = fn.kind === k.FunctionDeclaration ? (fn as Ast.FunctionDeclaration).name
    : fn.parent?.kind === k.VariableDeclaration && (fn.parent as Ast.VariableDeclaration).initializer === fn ? (fn.parent as Ast.VariableDeclaration).name : undefined;
  if (declared) {
    if (declared.kind !== k.Identifier) return undefined;
    const use = valueUse(compiler, sourceFile, declared as Ast.Identifier);
    return use && { ...use, names: [...use.names, (declared as Ast.Identifier).text] };
  }
  // A method of a class is a member, called by its name.
  if (fn.kind === k.MethodDeclaration && fn.parent?.kind !== k.ObjectLiteralExpression) return undefined;
  return walkUp(compiler, fn);
}

/**
 * From a function, or a name of one used as a value, up to where it is handed: through the calls it is an argument
 * of, the objects and lists it is in, to what holds, returns, renders or assigns it. Undefined where that is nothing
 * that runs it: an object member replaced later, a const or function nobody refers to, a parameter written over.
 */
function walkUp(compiler: Compiler, start: Ast.Node): HandedOn | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  const sourceFile = start.getSourceFile();
  const transparent = (node: Ast.Node) => node.kind === k.ParenthesizedExpression || node.kind === k.AsExpression ||
    node.kind === k.SatisfiesExpression || node.kind === k.NonNullExpression || node.kind === k.TypeAssertionExpression;
  const fn = start;
  let node: Ast.Node = start;
  let to: string | undefined;
  /** What it is a member or an item of on the way up, before any call: `an object`, `a list`. */
  let via: string | undefined;
  let callee: Ast.Node | undefined;
  /** The name of the member the function is (`get` of `{ get(t) { ... } }`), once inside an object literal. */
  let memberName: string | null | undefined;
  /** Whether it is so as the entry of a `Map` written out, under the key `memberName`. */
  let inMap = false;
  const names: string[] = [];
  for (;;) {
    const parent: Ast.Node | undefined = node.parent;
    if (!parent) return undefined;
    if (transparent(parent)) { node = parent; continue; }
    // A member of the function (`<Card.Header>`, `Card.displayName`) is read, not the function handed on; but for the
    // three that call it.
    if (!callee && !via && parent.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).expression === node &&
      !CALLS_IT.has((parent as Ast.PropertyAccessExpression).name.text)) return undefined;
    if (parent.kind === k.CallExpression || parent.kind === k.NewExpression) {
      const call = parent as Ast.CallExpression;
      // Called in place: the function itself is followed (an IIFE), what a call made of it is called (`wrap(f)(todo)`).
      if (call.expression === node) return node === fn ? undefined : { to: to ?? 'a call', top: call, callee, names };
      if (!callee && overwritten(compiler, call, node)) return undefined;
      // Members written onto a class's prototype are run by their name, which the compiler looks up across the project.
      if (!callee && prototypePatch(compiler, call)) return undefined;
      to ??= `${call.expression.getText(sourceFile)}(...)${via ? ` in ${via}` : ''}`;
      callee ??= call.expression;
      node = parent;
      continue;
    }
    if (parent.kind === k.PropertyAssignment || parent.kind === k.ShorthandPropertyAssignment || parent.kind === k.ObjectLiteralExpression) {
      // A member a later one of the same name may replace (`{ ...{ f: a }, f: b }`) is not known to run: not said.
      const member = parent.kind === k.ObjectLiteralExpression ? node : parent;
      const literal = (parent.kind === k.ObjectLiteralExpression ? parent : parent.parent!) as Ast.ObjectLiteralExpression;
      memberName = propertyName(compiler, member, sourceFile);
      if (memberName) names.push(memberName);
      if (replacedLater(compiler, literal, member, memberName, sourceFile)) return undefined;
      node = literal;
      via ??= 'an object';
      continue;
    }
    if (parent.kind === k.SpreadAssignment) {
      const literal = parent.parent as Ast.ObjectLiteralExpression;
      if (replacedLater(compiler, literal, parent, memberName, sourceFile)) return undefined;
      node = literal;
      continue;
    }
    if (parent.kind === k.ArrayLiteralExpression || parent.kind === k.SpreadElement || parent.kind === k.ConditionalExpression) {
      // `new Map([['mail', (todo) => ...]])`: the function `get('mail')` gives.
      const entry = !callee && !via ? mapEntry(compiler, parent, node) : undefined;
      if (entry) {
        memberName = entry.key;
        node = entry.map;
        inMap = true;
        via = 'a Map';
        continue;
      }
      node = parent;
      if (parent.kind !== k.ConditionalExpression) via ??= 'a list';
      continue;
    }
    if (parent.kind === k.JsxExpression) {
      const attribute = parent.parent;
      if (attribute?.kind === k.JsxAttribute) {
        const element = attribute.parent?.parent as Ast.JsxOpeningElement | undefined;
        to ??= `the prop ${(attribute as Ast.JsxAttribute).name.getText(sourceFile)} of <${element?.tagName.getText(sourceFile) ?? '?'}>${via ? ` in ${via}` : ''}`;
      }
      return { to: to ?? 'a JSX child', top: parent, callee, names };
    }
    if (parent.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).initializer === node) {
      const name = (parent as Ast.VariableDeclaration).name;
      if (name.kind !== k.Identifier) return { to: to ?? 'a pattern', top: node, callee, names };
      const held = `"${(name as Ast.Identifier).text}"`;
      if (!referenced(compiler, sourceFile, name as Ast.Identifier)) return undefined;
      if (!callee && patchesOnly(compiler, sourceFile, name as Ast.Identifier)) return undefined;
      // A member of an object held here that every use reads another member of (`formats.summary(todo)` beside `mail`).
      if (!callee && (inMap || node.kind === k.ObjectLiteralExpression) && memberName && !memberUsed(compiler, sourceFile, name as Ast.Identifier, memberName, inMap)) return undefined;
      return { to: to ?? (via ? `${via} held in ${held}` : held), top: node, callee, names: [...names, (name as Ast.Identifier).text], holder: name as Ast.Identifier };
    }
    if (parent.kind === k.ReturnStatement || (parent.kind === k.ArrowFunction && (parent as Ast.ArrowFunction).body === node)) {
      // What a function returns is handed to who calls it: a function nobody refers to hands it to no one.
      let owner: Ast.Node | undefined = parent;
      while (owner && owner.kind !== k.FunctionDeclaration && owner.kind !== k.ArrowFunction && owner.kind !== k.FunctionExpression && owner.kind !== k.MethodDeclaration) owner = owner.parent;
      const ownerName = owner && declaredName(compiler, owner);
      if (ownerName && !referenced(compiler, sourceFile, ownerName)) return undefined;
      // Where the function that returns it is handed on in turn (`apply(flag ? makeText : makeDone, todo)`): what that
      // is handed to names it too, a few steps deep (a ring of functions returning each other ends).
      const further = ownerName && returnDepth < 4 ? (returnDepth++, valueUseOnce(compiler, sourceFile, ownerName)) : undefined;
      const passed = ownerName && !further ? passedTo(compiler, sourceFile, ownerName) : undefined;
      return {
        to: to ?? (ownerName ? `the callers of "${ownerName.text}"` : 'the caller it is returned to'), top: node, callee: callee ?? further?.callee ?? passed,
        names: [...names, ...ownerName ? [ownerName.text] : [], ...further?.names ?? [], ...passed ? [leftmost(compiler, passed)].filter((name): name is string => !!name) : []],
      };
    }
    if (parent.kind === k.ExportAssignment) return undefined;
    if (parent.kind === k.BinaryExpression && (parent as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken &&
        (parent as Ast.BinaryExpression).right === node) {
      const target = (parent as Ast.BinaryExpression).left;
      return { to: to ?? `"${target.getText(sourceFile)}"`, top: parent, callee, names: [...names, ...[leftmost(compiler, target), memberOf(compiler, target)].filter((name): name is string => !!name)] };
    }
    if (parent.kind === k.ExpressionStatement || parent.kind === k.BinaryExpression) {
      return { to: to ?? 'an assignment', top: node, callee, names };
    }
    if (parent.kind === k.PropertyDeclaration) return undefined;
    return { to: to ?? 'code the compiler does not follow', top: node, callee, names };
  }
}

/**
 * Whether the field of a read is selected on its type by a query of a module that imports what holds the function
 * (`columnDefs={importedColumns}`): a library's columns held in a module of their own are followed where they are
 * handed the rows, and their reads land in that module's query, not in a fragment of this one.
 */
function selectedWhereImported(compiler: Compiler, byFile: ReadonlyMap<string, ModuleAnalysis>, file: string, names: readonly string[]): (read: ReadProvenance) => boolean {
  const importers = compiler.importersOf([file]).filter((other) => other !== file &&
    names.some((name) => new RegExp(`\\b${name}\\b`).test(compiler.sourceTextOf(other) ?? '')));
  if (!importers.length) return () => false;
  return (read) => read.lands.some((land) => importers.some((other) => (byFile.get(other)?.operations ?? []).some((operation) => {
    let found = false;
    walkSelectionSets(operation.set, (set) => {
      if (set.type === land.set.type && [...set.fields.values()].some((field) => field.name === read.field)) found = true;
    });
    return found;
  })));
}

/** `Object.assign(C.prototype, ...)`, `Object.setPrototypeOf(C.prototype, ...)`, `Object.defineProperty(C.prototype, ...)`. */
function prototypePatch(compiler: Compiler, call: Ast.CallExpression): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  const sourceFile = call.getSourceFile();
  if (!/^Object\.(assign|setPrototypeOf|defineProperty|defineProperties)$/.test(call.expression.getText(sourceFile))) return false;
  const target = call.arguments[0];
  return !!target && target.kind === k.PropertyAccessExpression && (target as Ast.PropertyAccessExpression).name.text === 'prototype';
}

/** The `Map` written out that `value` is an entry's value in (`new Map([['mail', value]])`), and the entry's key, a string. */
function mapEntry(compiler: Compiler, pair: Ast.Node, value: Ast.Node): { map: Ast.Node; key: string } | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  const list = pair.parent;
  const map = list?.parent;
  if (pair.kind !== k.ArrayLiteralExpression || list?.kind !== k.ArrayLiteralExpression || map?.kind !== k.NewExpression) return undefined;
  const [key, held] = (pair as Ast.ArrayLiteralExpression).elements;
  const { expression, arguments: given } = map as Ast.NewExpression;
  if (held !== value || key?.kind !== k.StringLiteral || expression.getText(map.getSourceFile()) !== 'Map' || given?.[0] !== list) return undefined;
  return { map, key: (key as Ast.StringLiteral).text };
}

/** Whether every use of a held object is as what a prototype patch copies from (`Object.assign(C.prototype, other)`). */
function patchesOnly(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  const uses = identifiersNamed(compiler, sourceFile, name.text).filter((id) => id !== name);
  return !exported(compiler, name) && uses.length > 0 && uses.every((id) => id.parent?.kind === k.CallExpression &&
    (id.parent as Ast.CallExpression).expression !== id && prototypePatch(compiler, id.parent as Ast.CallExpression));
}

/** Whether a declared name is used anywhere in its module, or exported (an importer may use it). */
function referenced(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  return identifiersNamed(compiler, sourceFile, name.text).some((id) => id !== name && id.parent?.kind !== k.VoidExpression) || exported(compiler, name) && importedAnywhere(compiler, sourceFile, name.text);
}

/** The function a name is handed to as an argument (`apply` of `apply(flag ? makeText : makeDone, todo)`), in its module. */
function passedTo(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier): Ast.Node | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  for (const id of identifiersNamed(compiler, sourceFile, name.text)) {
    let node: Ast.Node = id;
    while (node.parent && (node.parent.kind === k.ConditionalExpression || node.parent.kind === k.ParenthesizedExpression ||
        node.parent.kind === k.ArrayLiteralExpression || node.parent.kind === k.PropertyAssignment || node.parent.kind === k.ObjectLiteralExpression)) node = node.parent;
    const call = node.parent;
    if (call && (call.kind === k.CallExpression || call.kind === k.NewExpression) && (call as Ast.CallExpression).expression !== node) return (call as Ast.CallExpression).expression;
  }
  return undefined;
}

let returnDepth = 0;
function valueUseOnce(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier): HandedOn | undefined {
  try {
    return valueUse(compiler, sourceFile, name);
  } finally {
    returnDepth--;
  }
}

/** The uses of a declared function's name as a value: not a call of it, not a JSX tag, not an export of it. */
function valueUses(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier, within?: ReadonlySet<string>): Ast.Identifier[] {
  const k = compiler.backend.ast.SyntaxKind;
  const files = !within || within.has(sourceFile.fileName) ? [sourceFile] : [];
  if (exported(compiler, name)) {
    for (const file of within ?? compiler.importersOf([sourceFile.fileName])) {
      const other = compiler.sourceFileOf(file);
      if (other && other !== sourceFile && !compiler.testOnly(file)) files.push(other);
    }
  }
  const out: Ast.Identifier[] = [];
  // (The name of another function's own is another function's: two components may each have their `show`.)
  const scope = bindingScope(compiler, name.parent!, name.text);
  for (const file of files) {
    for (const id of identifiersNamed(compiler, file, name.text)) {
      if (id === name || bindingScope(compiler, id, name.text) !== (file === sourceFile ? scope : undefined)) continue;
      const parent = id.parent;
      if (!parent) continue;
      if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && (parent as Ast.CallExpression).expression === id) continue;
      if (parent.kind === k.JsxOpeningElement || parent.kind === k.JsxSelfClosingElement || parent.kind === k.JsxClosingElement) continue;
      if (parent.kind === k.ExportSpecifier || parent.kind === k.ImportSpecifier || parent.kind === k.ImportClause || parent.kind === k.ExportAssignment) continue;
      if (parent.kind === k.TypeQuery || parent.kind === k.QualifiedName || parent.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).name === id) continue;
      if (parent.kind === k.PropertyAssignment && (parent as Ast.PropertyAssignment).name === id) continue;
      if (parent.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).name === id) continue;
      // (`namespace Card { ... }` beside a function `Card` gives it members.)
      if (parent.kind === k.FunctionDeclaration || parent.kind === k.ModuleDeclaration || parent.kind === k.Parameter || parent.kind === k.BindingElement) continue;
      // `void f` discards it.
      if (parent.kind === k.VoidExpression) continue;
      out.push(id);
    }
  }
  return out;
}

/** The innermost function around a node that binds a name, as a parameter or in its body; undefined for the module. */
function bindingScope(compiler: Compiler, node: Ast.Node, name: string): Ast.Node | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  const binds = (at: Ast.Node, fn: Ast.Node): boolean => {
    if ((at.kind === k.Parameter || at.kind === k.VariableDeclaration || at.kind === k.BindingElement || at.kind === k.FunctionDeclaration) && at !== fn) {
      const declared = (at as Ast.ParameterDeclaration).name as Ast.Node | undefined;
      if (declared?.kind === k.Identifier && (declared as Ast.Identifier).text === name) return true;
    }
    if (at !== fn && isFunction(compiler, at)) return false;
    return !!at.forEachChild((child) => binds(child, fn) || undefined);
  };
  // (A function declaration's own name is bound around it.)
  let from: Ast.Node | undefined = node;
  if (node.kind === k.FunctionDeclaration && ((node as Ast.FunctionDeclaration).name as Ast.Identifier | undefined)?.text === name) from = node.parent;
  for (; from; from = from.parent) if (isFunction(compiler, from) && binds(from, from)) return from;
  return undefined;
}

/** The first use of a declared function's name as a value that hands it on (see `walkUp`). */
function valueUse(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier): HandedOn | undefined {
  for (const id of valueUses(compiler, sourceFile, name)) {
    const handed = walkUp(compiler, id);
    if (handed) return handed;
  }
  return undefined;
}

/** Whether a spread's place (the data handed, `todo` of `format(todo)` or of `<Row todo={todo} />`) is a call of a name. */
function calledByName(compiler: Compiler, file: string, place: { start: number; end: number }, name: string): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  const sourceFile = compiler.sourceFileOf(file);
  if (!sourceFile) return false;
  let found: Ast.Node | undefined;
  const visit = (node: Ast.Node): void => {
    if (found || node.end < place.start || node.pos > place.end) return;
    if (node.getStart(sourceFile) === place.start && node.end === place.end) found = node;
    node.forEachChild(visit);
  };
  visit(sourceFile);
  let node = found;
  while (node?.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.NonNullExpression || node.parent.kind === k.AsExpression ||
      node.parent.kind === k.JsxExpression || node.parent.kind === k.JsxAttribute || node.parent.kind === k.JsxAttributes || node.parent.kind === k.SpreadElement ||
      node.parent.kind === k.JsxSpreadAttribute)) node = node.parent;
  const parent = node?.parent;
  if (!parent) return false;
  if (parent.kind === k.CallExpression) {
    const callee = (parent as Ast.CallExpression).expression;
    return callee.kind === k.Identifier && (callee as Ast.Identifier).text === name;
  }
  if (parent.kind === k.JsxOpeningElement || parent.kind === k.JsxSelfClosingElement) {
    return (parent as Ast.JsxOpeningElement).tagName.getText(sourceFile) === name;
  }
  return false;
}

function isFunction(compiler: Compiler, node: Ast.Node): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  return node.kind === k.FunctionDeclaration || node.kind === k.ArrowFunction || node.kind === k.FunctionExpression || node.kind === k.MethodDeclaration;
}

function exported(compiler: Compiler, name: Ast.Identifier): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  let declaration: Ast.Node | undefined = name.parent;
  if (declaration?.kind === k.VariableDeclaration) declaration = declaration.parent?.parent;
  const modifiers = (declaration as { modifiers?: readonly Ast.Node[] } | undefined)?.modifiers;
  if (modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) return true;
  // `export { name }` further down.
  return identifiersNamed(compiler, name.getSourceFile(), name.text).some((id) => id.parent?.kind === k.ExportSpecifier);
}

function importedAnywhere(compiler: Compiler, sourceFile: Ast.SourceFile, name: string): boolean {
  return compiler.importersOf([sourceFile.fileName]).some((file) => file !== sourceFile.fileName && (compiler.sourceTextOf(file) ?? '').includes(name));
}

function identifiersNamed(compiler: Compiler, sourceFile: Ast.SourceFile, name: string): Ast.Identifier[] {
  const k = compiler.backend.ast.SyntaxKind;
  const out: Ast.Identifier[] = [];
  if (!sourceFile.text.includes(name)) return out;
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.Identifier && (node as Ast.Identifier).text === name) out.push(node as Ast.Identifier);
    node.forEachChild(visit);
  };
  visit(sourceFile);
  return out;
}

/** The name a callee starts with (`bus` of `bus.on`). */
function leftmost(compiler: Compiler, callee: Ast.Node): string | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  let node = callee;
  while (node.kind === k.PropertyAccessExpression || node.kind === k.CallExpression || node.kind === k.ElementAccessExpression) {
    node = (node as Ast.PropertyAccessExpression).expression;
  }
  return node.kind === k.Identifier ? (node as Ast.Identifier).text : undefined;
}

/**
 * The statements (at the top level) of some modules that hold an error or a place it relates to, what names they refer
 * to and declare. Only the modules given: a name of another module (every screen is a `Screen`) is no connection.
 */
interface ErrorStatements {
  readonly statements: ReadonlySet<Ast.Node>;
  readonly names: ReadonlySet<string>;
  readonly declared: ReadonlySet<string>;
}

function errorStatements(compiler: Compiler, errors: readonly Diagnostic[], files: ReadonlySet<string>, byFile: Map<string, Ast.Node[]>): ErrorStatements {
  if (!byFile.size) {
    for (const error of errors) {
      if (error.code === codes.orphanReads) continue;
      for (const place of [error, ...error.related ?? []]) {
        const statement = statementAt(compiler, place);
        if (!statement) continue;
        const list = byFile.get(place.file) ?? byFile.set(place.file, []).get(place.file)!;
        if (!list.includes(statement)) list.push(statement);
      }
    }
  }
  const statements = new Set<Ast.Node>();
  const names = new Set<string>();
  const declared = new Set<string>();
  for (const file of files) {
    for (const statement of byFile.get(file) ?? []) {
      statements.add(statement);
      for (const name of namesIn(compiler, statement, boundWithin(compiler, statement))) names.add(name);
      for (const name of declaredNames(compiler, statement)) declared.add(name);
    }
  }
  return { statements, names, declared };
}

/** The statement of its module a place is in. */
function statementAt(compiler: Compiler, place: { file: string; start: number }): Ast.Node | undefined {
  return compiler.sourceFileOf(place.file)?.statements.find((each) => place.start >= each.pos && place.start < each.end);
}

/** The names a statement of a module binds inside it, which are not the module's: parameters, and what its functions declare. */
function boundWithin(compiler: Compiler, statement: Ast.Node | undefined): Set<string> {
  const k = compiler.backend.ast.SyntaxKind;
  const out = new Set<string>();
  const visit = (node: Ast.Node, inside: boolean): void => {
    if (inside && (node.kind === k.Parameter || node.kind === k.VariableDeclaration || node.kind === k.BindingElement || node.kind === k.FunctionDeclaration)) {
      const name = (node as Ast.ParameterDeclaration).name as Ast.Node | undefined;
      if (name?.kind === k.Identifier) out.add((name as Ast.Identifier).text);
    }
    const within = inside || isFunction(compiler, node) || node.kind === k.Constructor;
    node.forEachChild((child) => visit(child, within));
  };
  if (statement) visit(statement, false);
  return out;
}

/**
 * A module, the modules it imports and those that import it. (Not every module of the project where it adds to another's
 * types, `declare module './registry'`: that connects it to those that see the type, not to what they call by a name.)
 */
function connectedFiles(compiler: Compiler, file: string): Set<string> {
  const out = new Set([file, ...compiler.importersOf([file], false)]);
  const sources = new Set(compiler.sourceFiles());
  // The generated module and its companions (`graphql.testing.ts`), also when they are in the project's sources.
  const output = compiler.config.output;
  const stem = output.replace(/\.[cm]?tsx?$/, '');
  for (const each of compiler.callerIndexOfProgram().resolvedImportsOf(file)) {
    // A module of the project it imports, and the others that import that one (a registry changed in one module and
    // read in another); not the generated module, which every module imports.
    if (!each.target || !sources.has(each.target) || each.target === output || each.target.startsWith(`${stem}.`)) continue;
    out.add(each.target);
    for (const sibling of compiler.importersOf([each.target], false)) out.add(sibling);
  }
  return out;
}

/** The statement of its module (at the top level) a node is in. */
function topStatement(compiler: Compiler, node: Ast.Node): Ast.Node {
  const k = compiler.backend.ast.SyntaxKind;
  let top = node;
  while (top.parent && top.parent.kind !== k.SourceFile) top = top.parent;
  return top;
}

/** The names a node refers to; without those of `bound`, but where one is a member's name (`column.cell`, `{ cell: f }`, `{ cell }`). */
function namesIn(compiler: Compiler, node: Ast.Node, bound?: ReadonlySet<string>): string[] {
  const k = compiler.backend.ast.SyntaxKind;
  const out: string[] = [];
  const visit = (each: Ast.Node): void => {
    if (each.kind === k.Identifier && (!bound?.has((each as Ast.Identifier).text) || isMemberName(each))) out.push((each as Ast.Identifier).text);
    each.forEachChild(visit);
  };
  const isMemberName = (each: Ast.Node): boolean => (each.parent?.kind === k.PropertyAccessExpression || each.parent?.kind === k.PropertyAssignment ||
    each.parent?.kind === k.ShorthandPropertyAssignment) &&
    (each.parent as Ast.PropertyAccessExpression).name === each;
  visit(node);
  return out;
}

/** The names a statement of a module declares: a function's, a class's, a const's (each name of its pattern). */
function declaredNames(compiler: Compiler, statement: Ast.Node): string[] {
  const k = compiler.backend.ast.SyntaxKind;
  if (statement.kind === k.FunctionDeclaration || statement.kind === k.ClassDeclaration) {
    const name = (statement as Ast.FunctionDeclaration).name;
    return name ? [name.text] : [];
  }
  if (statement.kind !== k.VariableStatement) return [];
  const out: string[] = [];
  const bind = (name: Ast.Node): void => {
    if (name.kind === k.Identifier) out.push((name as Ast.Identifier).text);
    else name.forEachChild((element) => { if (element.kind === k.BindingElement) bind((element as Ast.BindingElement).name as Ast.Node); });
  };
  for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) bind(declaration.name);
  return out;
}

/** The names statements of a module declare, with the module's other names for them (`const Alias = Inner`). */
function ownNames(compiler: Compiler, own: readonly Ast.Node[]): string[] {
  const k = compiler.backend.ast.SyntaxKind;
  const names = new Set(own.flatMap((statement) => declaredNames(compiler, statement)));
  const again = own.flatMap((statement) => [...statement.getSourceFile().statements]).flatMap((statement) =>
    statement.kind === k.VariableStatement ? [...(statement as Ast.VariableStatement).declarationList.declarations] : []);
  for (let size = -1; size !== names.size;) {
    size = names.size;
    for (const { name, initializer } of again) {
      if (name.kind === k.Identifier && initializer?.kind === k.Identifier && names.has((initializer as Ast.Identifier).text)) names.add((name as Ast.Identifier).text);
    }
  }
  return [...names];
}

/**
 * The statements declaring what a callee starts with: in its module, or in the project module it imports it from; and
 * the class of an instance held in a const (`const bus = new Bus()`).
 */
function calleeDeclarations(compiler: Compiler, callee: Ast.Node): Ast.Node[] {
  const k = compiler.backend.ast.SyntaxKind;
  const out: Ast.Node[] = [];
  const find = (sourceFile: Ast.SourceFile, name: string, depth: number): void => {
    if (depth > 3) return;
    for (const id of identifiersNamed(compiler, sourceFile, name)) {
      const parent = id.parent;
      if (parent?.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).name === id) {
        out.push(topStatement(compiler, parent));
        const initializer = (parent as Ast.VariableDeclaration).initializer;
        if (initializer?.kind === k.NewExpression && (initializer as Ast.NewExpression).expression.kind === k.Identifier) {
          find(sourceFile, ((initializer as Ast.NewExpression).expression as Ast.Identifier).text, depth + 1);
        }
        return;
      }
      if ((parent?.kind === k.FunctionDeclaration || parent?.kind === k.ClassDeclaration) && (parent as Ast.FunctionDeclaration).name === id) {
        out.push(topStatement(compiler, parent));
        return;
      }
      if (parent?.kind === k.ImportSpecifier && (parent as Ast.ImportSpecifier).name === id) {
        const imported = (parent as Ast.ImportSpecifier).propertyName?.getText(sourceFile) ?? name;
        let declaration: Ast.Node | undefined = parent;
        while (declaration && declaration.kind !== k.ImportDeclaration) declaration = declaration.parent;
        const specifier = (declaration as Ast.ImportDeclaration | undefined)?.moduleSpecifier.getText(sourceFile).slice(1, -1);
        const target = compiler.callerIndexOfProgram().resolvedImportsOf(sourceFile.fileName).find((each) => each.specifier === specifier)?.target;
        const other = target && compiler.sourceFiles().includes(target) ? compiler.sourceFileOf(target) : undefined;
        if (other) find(other, imported, depth + 1);
        return;
      }
    }
  };
  const name = leftmost(compiler, callee);
  if (name) find(callee.getSourceFile(), name, 0);
  return out;
}

/** The name a function is declared or held under (`function f`, `const f = () => ...`). */
function declaredName(compiler: Compiler, fn: Ast.Node): Ast.Identifier | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  const name = fn.kind === k.FunctionDeclaration ? (fn as Ast.FunctionDeclaration).name
    : fn.parent?.kind === k.VariableDeclaration && (fn.parent as Ast.VariableDeclaration).initializer === fn ? (fn.parent as Ast.VariableDeclaration).name : undefined;
  return name?.kind === k.Identifier ? name as Ast.Identifier : undefined;
}

/** Whether a module imports a name from outside the project (`import * as R from 'ramda'`). */
function importedFromPackage(compiler: Compiler, sourceFile: Ast.SourceFile, name: string): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  for (const id of identifiersNamed(compiler, sourceFile, name)) {
    const { parent } = id;
    if (parent?.kind !== k.NamespaceImport && parent?.kind !== k.ImportClause && parent?.kind !== k.ImportSpecifier) continue;
    let declaration: Ast.Node | undefined = parent;
    while (declaration && declaration.kind !== k.ImportDeclaration) declaration = declaration.parent;
    const specifier = (declaration as Ast.ImportDeclaration | undefined)?.moduleSpecifier.getText(sourceFile).slice(1, -1);
    const target = compiler.callerIndexOfProgram().resolvedImportsOf(sourceFile.fileName).find((each) => each.specifier === specifier)?.target;
    return !target || !compiler.sourceFiles().includes(target);
  }
  return false;
}

/** The name of a member of an object literal; null when it is computed. */
function propertyName(compiler: Compiler, member: Ast.Node, sourceFile: Ast.SourceFile): string | null {
  const k = compiler.backend.ast.SyntaxKind;
  const name = (member as Ast.PropertyAssignment).name as Ast.Node | undefined;
  if (!name) return null;
  if (name.kind === k.Identifier || name.kind === k.StringLiteral || name.kind === k.NumericLiteral) return (name as Ast.Identifier).text;
  void sourceFile;
  return null;
}

/** Whether a member after `member` in the literal may replace the one named `name`: one of that name, a computed one, a spread. */
function replacedLater(compiler: Compiler, literal: Ast.ObjectLiteralExpression, member: Ast.Node, name: string | null | undefined, sourceFile: Ast.SourceFile): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  const index = literal.properties.findIndex((each) => each === member);
  if (index < 0) return false;
  return literal.properties.slice(index + 1).some((later) => {
    if (later.kind === k.SpreadAssignment) return true;
    const laterName = propertyName(compiler, later, sourceFile);
    return laterName === null || name === null || laterName === name;
  });
}

/** The member an assignment writes (`cell` of `column.cell`, `showLoose` of `C.prototype.showLoose`). */
function memberOf(compiler: Compiler, target: Ast.Node): string | undefined {
  const k = compiler.backend.ast.SyntaxKind;
  if (target.kind === k.PropertyAccessExpression) return (target as Ast.PropertyAccessExpression).name.text;
  if (target.kind === k.ElementAccessExpression) {
    const argument = (target as Ast.ElementAccessExpression).argumentExpression;
    if (argument.kind === k.StringLiteral) return (argument as Ast.StringLiteral).text;
  }
  return undefined;
}

/**
 * Whether the function a call hands `argument` to writes over that parameter before anything reads it
 * (`function passOnLast(value, other) { value = other; return value; }`): what is handed there never runs, and the
 * compiler, which follows the callee, knows. Only a callee of the project the call names, found by its name in the
 * module or the module it is imported from, and only its first statements, in order.
 */
function overwritten(compiler: Compiler, call: Ast.CallExpression, argument: Ast.Node): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  const index = (call.arguments ?? []).findIndex((each) => each === argument);
  if (index < 0 || call.expression.kind !== k.Identifier) return false;
  const name = (call.expression as Ast.Identifier).text;
  const file = call.getSourceFile();
  const files = [file, ...compiler.callerIndexOfProgram().resolvedImportsOf(file.fileName).flatMap((each) => each.target ? [compiler.sourceFileOf(each.target) ?? []].flat() : [])];
  for (const each of files) {
    for (const id of identifiersNamed(compiler, each, name)) {
      const fn = id.parent?.kind === k.FunctionDeclaration ? id.parent as Ast.FunctionDeclaration : undefined;
      if (!fn || fn.name !== id || !fn.body) continue;
      const parameter = fn.parameters[index];
      if (!parameter || parameter.dotDotDotToken || parameter.name.kind !== k.Identifier) return false;
      const own = (parameter.name as Ast.Identifier).text;
      const mentions = (node: Ast.Node): boolean => (node.kind === k.Identifier && (node as Ast.Identifier).text === own) || !!node.forEachChild(mentions);
      for (const statement of fn.body.statements) {
        const expression = statement.kind === k.ExpressionStatement ? (statement as Ast.ExpressionStatement).expression : undefined;
        if (expression?.kind === k.BinaryExpression && (expression as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken &&
            (expression as Ast.BinaryExpression).left.kind === k.Identifier && ((expression as Ast.BinaryExpression).left as Ast.Identifier).text === own &&
            !mentions((expression as Ast.BinaryExpression).right)) return true;
        if (mentions(statement)) return false;
      }
      return false;
    }
  }
  return false;
}

/**
 * Whether a member of the object a const holds may be used: some use of the const is not a read of another member by
 * its name (`formats.summary`, `formats['summary']`): it is handed on whole, spread, read by a computed key. In the
 * module and in those importing it (by the const's name, or the name a default import gives it). Under another name of
 * the module too (`const format = long ? longer : shorter`), by the uses of that.
 */
function memberUsed(compiler: Compiler, sourceFile: Ast.SourceFile, name: Ast.Identifier, member: string, inMap = false, depth = 0): boolean {
  const k = compiler.backend.ast.SyntaxKind;
  const uses: Ast.Identifier[] = identifiersNamed(compiler, sourceFile, name.text).filter((id) => id !== name);
  const exportedDefault = sourceFile.statements.some((statement) => statement.kind === k.ExportAssignment &&
    (statement as Ast.ExportAssignment).expression.kind === k.Identifier && ((statement as Ast.ExportAssignment).expression as Ast.Identifier).text === name.text);
  if (exported(compiler, name) || exportedDefault) {
    for (const file of compiler.importersOf([sourceFile.fileName])) {
      const other = compiler.sourceFileOf(file);
      if (!other || other === sourceFile) continue;
      const locals = new Set<string>([name.text]);
      for (const statement of other.statements) {
        const clause = statement.kind === k.ImportDeclaration ? (statement as Ast.ImportDeclaration).importClause : undefined;
        if (!clause) continue;
        if (exportedDefault && clause.name) locals.add(clause.name.text);
        const bindings = clause.namedBindings;
        if (bindings?.kind === k.NamedImports) {
          for (const element of (bindings as Ast.NamedImports).elements) if ((element.propertyName ?? element.name).text === name.text) locals.add(element.name.text);
        } else if (bindings?.kind === k.NamespaceImport) return true;
      }
      for (const local of locals) uses.push(...identifiersNamed(compiler, other, local));
    }
  }
  const whole = (id: Ast.Node): boolean => {
    const parent = id.parent;
    if (!parent) return true;
    // One of two, or under a wrapper of the syntax: where that goes. Compared with another: read of nothing.
    if (parent.kind === k.ParenthesizedExpression || parent.kind === k.NonNullExpression || parent.kind === k.AsExpression || parent.kind === k.SatisfiesExpression) return whole(parent);
    if (parent.kind === k.ConditionalExpression) return (parent as Ast.ConditionalExpression).condition !== id && whole(parent);
    if (parent.kind === k.BinaryExpression) {
      const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
      if (operator === k.EqualsEqualsEqualsToken || operator === k.ExclamationEqualsEqualsToken) return false;
      if (operator === k.BarBarToken || operator === k.QuestionQuestionToken || operator === k.AmpersandAmpersandToken) return whole(parent);
    }
    if (depth < 4 && parent.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).initializer === id) {
      const alias = (parent as Ast.VariableDeclaration).name;
      const list = parent.parent as Ast.VariableDeclarationList;
      if (alias.kind === k.Identifier && list.flags & compiler.backend.ast.NodeFlags.Const && !exported(compiler, alias as Ast.Identifier)) {
        return memberUsed(compiler, id.getSourceFile(), alias as Ast.Identifier, member, inMap, depth + 1);
      }
    }
    // An import or export of it says nothing of which member is read.
    if (parent.kind === k.ImportSpecifier || parent.kind === k.ImportClause || parent.kind === k.ExportSpecifier || parent.kind === k.ExportAssignment) return false;
    if (parent.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).expression === id) {
      const method = (parent as Ast.PropertyAccessExpression).name.text;
      if (!inMap) return method === member;
      // `formats.get('mail')`: that entry. What asks for no entry reads none.
      if (method === 'has' || method === 'size' || method === 'keys' || method === 'delete') return false;
      const key = method === 'get' && parent.parent?.kind === k.CallExpression && (parent.parent as Ast.CallExpression).expression === parent
        ? (parent.parent as Ast.CallExpression).arguments[0] : undefined;
      return key?.kind !== k.StringLiteral || (key as Ast.StringLiteral).text === member;
    }
    if (parent.kind === k.ElementAccessExpression && (parent as Ast.ElementAccessExpression).expression === id) {
      const key = (parent as Ast.ElementAccessExpression).argumentExpression;
      return key.kind !== k.StringLiteral || (key as Ast.StringLiteral).text === member;
    }
    if (parent.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).name === id) return false;
    if (parent.kind === k.TypeQuery) return false;
    return true;
  };
  return uses.some(whole);
}
