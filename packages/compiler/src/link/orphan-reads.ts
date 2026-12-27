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
import { isEnumType, isScalarType } from 'graphql';
import type { Ast } from '../checker/backend.ts';
import type { Compiler } from '../compiler/compiler.ts';
import type { LinkedOperation } from '../compiler/compiler-types.ts';
import type { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { usesOfGifts } from '../analysis/packages/unnamed-members.ts';
import type { ReadProvenance } from '../analysis/analysis-results.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import type { FragmentIR, RootIR, SpreadNode } from '../ir.ts';
import { walkSelectionSets } from '../ir.ts';
import { boundWithin, declaredName, declaredNames, exported, identifiersNamed, importedFromPackage, isFunction, leftmost, namesIn, ownNames, statementAt, topStatement } from './orphan-names.ts';
import { calleeDeclarations, connectedFiles, errorStatements } from './orphan-errors.ts';
import { calledByName, handedOn, type HandedOn, valueUses, walkUp } from './handed-on.ts';

const keyOf = (fragment: { file: string; name: string }) => `${fragment.file}\0${fragment.name}`;

export function orphanReads(
  compiler: Compiler,
  analyses: readonly ModuleAnalysis[],
  operations: readonly LinkedOperation[],
  diagnostics: readonly Diagnostic[],
  /** Look for the uses of a function some query does include in these modules only. */
  usedIn?: ReadonlySet<string>,
  /** The modules no type of the schema can be in (see `schemaModules`), which may still take it out of a member typed `unknown`. */
  outside: readonly ModuleAnalysis[] = [],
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

  const out: Diagnostic[] = [...elementReads(analyses, outside), ...looseMembers(analyses, outside)];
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
  // Where each fragment is spread, by its key: one walk of the project's selections, not one per fragment.
  let spreadAt: Map<string, { root: RootIR; file: string; spread: SpreadNode }[]> | undefined;
  const placesOf = (key: string) => {
    if (!spreadAt) {
      spreadAt = new Map();
      for (const { file, operations, fragments } of byFile.values()) {
        for (const root of [...operations, ...fragments.values()]) {
          walkSelectionSets(root.set, (set) => {
            for (const spread of set.spreads.values()) {
              const places = spreadAt!.get(keyOf(spread));
              if (places) places.push({ root, file, spread });
              else spreadAt!.set(keyOf(spread), [{ root, file, spread }]);
            }
          });
        }
      }
    }
    return spreadAt.get(key) ?? [];
  };
  for (const [key, { fragment, analysis }] of byKey) {
    if (!reached.has(key) || fragment.consumer || compiler.testOnly(fragment.file)) continue;
    if (origins.some((origin) => origin.key === key)) continue;
    const fn = analysis.fragmentFunction(fragment);
    if (!fn || analysis.ownerOf(fragment).readsFrom || !compiler.spreadable(fragment)) continue;
    const declared = declaredName(compiler, fn);
    if (!declared || (fn.kind !== k.FunctionDeclaration && fn.parent?.kind !== k.VariableDeclaration)) continue;
    // Spread somewhere other than at a call of it by name: a hand-over the compiler follows, which may be this one.
    const followedElsewhere = placesOf(key)
      .filter(({ file, spread }) => !calledByName(compiler, file, spread, declared.text))
      .map(({ root }) => root);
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
function elementReads(analyses: readonly ModuleAnalysis[], outside: readonly ModuleAnalysis[]): Diagnostic[] {
  let given: Set<string> | undefined;
  // (One that can name no type of the schema reads the element just the same: typed any, it says nothing of the data.)
  return [...analyses, ...outside].flatMap((analysis) => {
    if (!analysis.readsElementProps()) return [];
    given ??= new Set(analyses.flatMap((each) => [...each.dataProps()]));
    return analysis.elementPropErrors(given);
  });
}

/** Data one module puts into a member typed `unknown` that another takes out of it (see `unnamed-members.ts`). */
function looseMembers(analyses: readonly ModuleAnalysis[], outside: readonly ModuleAnalysis[]): Diagnostic[] {
  const every = [...analyses, ...outside];
  const named = new Map<string, ModuleAnalysis[]>();
  for (const analysis of every) for (const name of analysis.looseNames()) {
    const declaring = named.get(name);
    if (declaring) declaring.push(analysis);
    else named.set(name, [analysis]);
  }
  const known = new Map<string, boolean>();
  const isLoose = (name: string): boolean => {
    let loose = known.get(name);
    if (loose === undefined) known.set(name, loose = !!named.get(name)?.some((analysis) => analysis.looseName(name)));
    return loose;
  };
  const put = analyses.map((analysis) => ({ analysis, ...analysis.looseGifts(isLoose) }));
  const typed = new Set(put.flatMap((each) => [...each.typed]));
  const gifts = put.map(({ analysis, gifts: own }) => ({ analysis, given: typed.size ? [...own, ...analysis.widenedGifts(typed)] : own })).filter(({ given }) => given.length);
  if (!gifts.length) return [];
  const all = gifts.flatMap(({ given }) => given);
  const uses = usesOfGifts(all, (members) => every.flatMap((analysis) => analysis.looseUses(members)));
  return gifts.flatMap(({ analysis, given }) => analysis.looseMemberErrors(given, uses)
    .filter((error) => !analysis.diagnostics.some((said) => said.code === error.code && said.start === error.start)));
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

/** The TypeScript of a scalar or enum type of the schema; undefined for a list, an object, an interface or a union. */
function scalarText(compiler: Compiler, type: { ofType?: unknown; name?: string; toString(): string }): string | undefined {
  const text = type.toString();
  if (text.startsWith('[')) return undefined;
  const name = type.name ?? text;
  const { scalars } = compiler.config;
  if (Object.hasOwn(scalars, name)) return scalars[name];
  if (name === 'String' || name === 'ID') return 'string';
  if (name === 'Int' || name === 'Float') return 'number';
  if (name === 'Boolean') return 'boolean';
  const named = compiler.schema.schema.getType(name);
  return isEnumType(named) ? 'string' : isScalarType(named) ? 'unknown' : undefined;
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
