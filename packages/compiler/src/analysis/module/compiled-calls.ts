/**
 * The edits that make a module's compiled code: each start with its operation, each read with its response key, and
 * the declarations a development build verifies.
 */
import type { Ast } from '../../checker/backend.ts';
import type { KeyRefusal, KeyRefusalCause } from '../../link/link.ts';
import { artifactBinding, type FragmentIR, type OperationIR, type VariableDef, KEYS_PROP, LATER_PROP } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { CheckedRead, FnNode } from '../analysis-types.ts';
import { checkedPaths, lookupText, outermost } from '../analyze-functions.ts';
import { AGAIN_BINDING, HELD_BINDING, IS_TEMPORARY_BINDING, KEYS_BINDING, OWN_BINDING, NO_KEYS, PAGE_PARAM, RECEIVER_BINDING, VERIFY_BINDING } from '../analyze-tables.ts';
import type { Edit, KeySites, KeyRewrites, LaterSite } from '../analysis-results.ts';
import type { ModuleAnalysis } from './module-analysis.ts';
import { executorEdits, textWithEdits } from '../operations/reducer-calls.ts';
import { isFnNode, skipOuter, textOf } from '../syntax-helpers.ts';
import { functionName } from '../module-syntax.ts';
import { isListType, symbolAt, symbolReferences, typeAt } from '../checker-access.ts';
import { entryOf } from '../owners/entries.ts';
import { isAssignment } from '../bindings/assignments.ts';
import { isPure } from '../operations/executor-calls.ts';
import { keyedPath } from '../operations/pages-operations.ts';
import { hasDefaults, pageParamEdits, pageParamText } from '../hoisting/page-parameters.ts';
import { namesBound } from './compiled-imports.ts';
import { adhocCaptures, capturesEdit, inputCopy, inputTypeOf, resolvedParamEdit } from './captures.ts';

/**
 * Every rewrite of the module, composed inside-out: an edit that contains others
 * carries their rewritten text, so queries, executor calls and field reads nest in
 * any order. An operation's final variables (`variablesOf`) are known once it is
 * linked, since linking adds those that fragment arguments need.
 */
export function rewrites(mod: ModuleAnalysis, 
  variablesOf: (operation: OperationIR) => readonly VariableDef[] = (operation) => operation.variables,
  verify = false,
  keys: KeyRewrites = NO_KEYS,
): Edit[] {
  const checked = verify ? checkedAt(mod) : [];
  mod.namesWritten.clear();
  const replaced = new Set(checked.flatMap((read) => {
    const id = keyOf(read.access);
    return [mod.aliasEdits.get(id), mod.aliasEdits.get(`${id}:call`), mod.aliasEdits.get(`${id}:close`)];
  }));
  // A read through the keys a site passes: the key it reads is looked up (see `keyRewrites`).
  const looked: Edit[] = [];
  for (const read of mod.checkedReads.values()) {
    const binding = keys.lookups.get(keyOf(read.access));
    const alias = mod.aliasEdits.get(keyOf(read.access));
    if (binding === undefined || !alias || replaced.has(alias)) continue;
    replaced.add(alias);
    looked.push(lookupEdit(mod, read, alias, binding));
  }
  const edits: Edit[] = [...mod.edits.filter((edit) => !replaced.has(edit)), ...looked, ...keys.edits];
  mod.lookups = keys.lookups;
  for (const operation of mod.operations) {
    if (operation.operation === 'query') edits.push(...queryEdit(mod, operation, variablesOf(operation)));
  }
  // Executor calls and checked reads take the text of what they contain: inner ones
  // first, so that an outer one's text includes theirs, checks included.
  mod.holdsReceiver = false;
  const composite = [
    ...mod.operations
      .filter((operation) => operation.operation !== 'query')
      .map((operation) => ({ size: operation.end - operation.start, apply: () => executorEdits(mod, operation, edits, variablesOf(operation)) })),
    ...mod.sharedCalls.map((call) => ({ size: call.end - call.start, apply: () => executorEdits(mod, call, edits, sharedVariables(mod, call, variablesOf(call.sharedWith!))) })),
    ...checked.map((read) => ({ size: read.call.end - read.call.getStart(mod.sourceFile), apply: () => [verifyEdit(mod, read, edits)] })),
  ].sort((a, b) => a.size - b.size);
  for (const { apply } of composite) edits.push(...apply());
  const held = verify ? heldEdits(mod) : [];
  mod.checksHeld = held.length > 0;
  return outermost([...edits, ...held]);
}

/**
 * The variables a call that shares an operation sends (see `sharedCalls`): the shared operation's, each of its own
 * arguments as this call writes it (the same text, from the same declarations), so it is evaluated here.
 */
function sharedVariables(mod: ModuleAnalysis, call: OperationIR, linked: readonly VariableDef[]): VariableDef[] {
  const own = new Map(call.sharedWith!.variables.map((variable, index) => [variable, call.variables[index]!]));
  return linked.map((variable) => own.get(variable) ?? variable);
}

/**
 * In a development build, a check of each state the compiler follows (see `heldState`) that
 * holds data of a query its component starts: after the state and the query's data are both
 * declared, `$tactiqlHeld(selected, [todos], "selected", "Selected")` hands the runtime the state
 * and the names the component declares from the query, so it can say (once per component and
 * state) when the state holds an object of an earlier result than the one shown now.
 */
function heldEdits(mod: ModuleAnalysis): Edit[] {
  const k = mod.kind;
  const edits: Edit[] = [];
  for (const [key, element] of mod.heldElements) {
    const value = mod.heldStates.get(key);
    const name = element.name;
    const statement = element.parent.parent.parent?.parent;
    const body = statement?.parent;
    const fn = body?.parent;
    if (!value || name?.kind !== k.Identifier || statement?.kind !== k.VariableStatement || body?.kind !== k.Block || !fn || !isFnNode(mod, fn) ||
        !same((fn as FnNode).body, body)) continue;
    const statements = (body as Ast.Block).statements;
    let last = statements.indexOf(statement as Ast.Statement);
    const current: string[] = [];
    for (const target of value.targets) {
      const operation = mod.operations.find((each) => each === target.root);
      const call = operation && mod.operationMeta.get(operation)?.call;
      if (!call) continue;
      // The statement of the component that declares what the query's data is called (`const todos = startQuery()...`).
      let around: Ast.Node = call;
      while (around.parent && !same(around.parent, body)) around = around.parent;
      if (around.kind !== k.VariableStatement || same(around, statement)) continue;
      for (const declaration of (around as Ast.VariableStatement).declarationList.declarations) {
        if (declaration.name.kind === k.Identifier && !current.includes((declaration.name as Ast.Identifier).text)) current.push((declaration.name as Ast.Identifier).text);
      }
      last = Math.max(last, statements.indexOf(around as Ast.Statement));
    }
    if (!current.length) continue;
    const component = functionName(mod, fn as FnNode) ?? 'the component';
    const state = (name as Ast.Identifier).text;
    const at = statements[last]!.end;
    edits.push({ start: at, end: at, text: `${bindingOf(mod, HELD_BINDING)}(${state}, [${current.join(', ')}], ${JSON.stringify(state)}, ${JSON.stringify(component)});` });
  }
  return edits;
}

/** A read of a key the site may rename: `user[$tactiqlKeys?.avatar_8958ccf1 ?? "avatar_8958ccf1"]`. */
function lookupEdit(mod: ModuleAnalysis, read: CheckedRead, alias: Edit, binding: string): Edit {
  const k = mod.kind;
  const { access, key } = read;
  const lookup = `[${lookupText(binding, key)}]`;
  if (access.kind === k.PropertyAccessExpression) {
    const receiver = (access as Ast.PropertyAccessExpression).expression;
    const optional = !!(access as Ast.PropertyAccessExpression).questionDotToken;
    return { start: receiver.end, end: alias.end, text: `${optional ? '?.' : ''}${lookup}` };
  }
  // `user["avatar"](...)`: the bracket is the alias edit's (a key with effects keeps them: `[(n++, ` ... `, "key")]`).
  if (alias.text.startsWith('[(')) return alias;
  return { start: alias.start, end: alias.end, text: lookup };
}

/**
 * How a function owning a fragment takes the hidden prop a site passes its response keys
 * in (see `KeyPlan` in link.ts): a destructured props parameter gets one more binding
 * (`{ user, size, $tactiql: $tactiqlKeys }`, also before a rest element, which then leaves it
 * out), a props parameter used only for its properties is read as `props.$tactiql`. Anything
 * else would lose the prop or hand it on to what does not expect it: why, then.
 */
export function keyParameter(mod: ModuleAnalysis, fragment: FragmentIR): { read: string; edits: Edit[] } | { reason: string; cause: KeyRefusalCause } {
  const known = mod.keyParameters.get(fragment);
  if (known) return known;
  const result = keyParameterUncached(mod, fragment);
  mod.keyParameters.set(fragment, result);
  return result;
}

/**
 * Why the reads of a fragment's fields under `keys` (those whose arguments come from the
 * fragment's own) cannot look their keys up in what a site passes: a read outside the
 * function owning the fragment has no binding to look in, one that also reads another
 * root's data would look that up too, and `insert.into` and a feed's source take the key
 * the compiler writes, not the one a site passes.
 */
export function keyReadsProblem(mod: ModuleAnalysis, fragment: FragmentIR, keys: ReadonlySet<string>): KeyRefusal | undefined {
  const fn = mod.fragmentFns.get(fragment);
  if (!fn || !keys.size) return undefined;
  const name = functionName(mod, fn) ?? fragment.name;
  const into = new Set(mod.keyedReads.map((read) => keyOf(read.access)));
  for (const read of mod.checkedReads.values()) {
    if (!read.roots.has(fragment.name) || !keys.has(read.key)) continue;
    const text = `"${textOf(mod, read.call)}"`;
    const start = read.access.getStart(mod.sourceFile);
    if (start < fn.getStart(mod.sourceFile) || read.access.end > fn.end) {
      return { cause: 'helper', why: `${text} is read outside ${name}, where the keys a site passes ${name} do not reach` };
    }
    for (let node = read.access.parent; node && node !== fn; node = node.parent) {
      if (node.kind !== mod.kind.CallExpression) continue;
      const operation = mod.operationsByCall.get(keyOf(node));
      if (operation && mod.operationMeta.get(operation)?.pages) {
        return { cause: 'feed', why: `${text} in ${name} is the page of a feed of ${name}'s data, whose first page is read by the key the compiler writes` };
      }
    }
    if (into.has(keyOf(read.access))) return { cause: 'insert', why: `${name} names ${text} in insert.into, which finds its list by the key the compiler writes` };
    if (read.roots.size > 1) return { cause: 'shared', why: `${text} in ${name} reads data that is not only ${name}'s, which keys of its site would rename too` };
  }
  return undefined;
}

/** Whether an expression of this module is an array or a tuple, possibly null. */
export function isListAt(mod: ModuleAnalysis, node: Ast.Node): boolean {
  return isListType(mod, typeAt(mod, node));
}

/** The function owning a fragment of this module (one per parameter slot holding data). */
export function fragmentFunction(mod: ModuleAnalysis, fragment: FragmentIR): FnNode | undefined {
  return mod.fragmentFns.get(fragment);
}

function keyParameterUncached(mod: ModuleAnalysis, fragment: FragmentIR): { read: string; edits: Edit[] } | { reason: string; cause: KeyRefusalCause } {
  const k = mod.kind;
  const fn = mod.fragmentFns.get(fragment);
  const name = fn ? functionName(mod, fn) ?? 'the component' : fragment.name;
  const slot = fn && entryOf(mod, fn)?.slots.find((candidate) => candidate.fragment === fragment.name);
  // The data itself as the parameter (`function Row({ text }: Todo)`) has no props object to hold the keys.
  if (!fn || !slot || slot.index !== 0 || !slot.path.length || !fn.body) return { reason: `${name} does not take the data as a prop of its props object`, cause: 'whole' };
  const parameter = fn.parameters[0]!;
  if (parameter.dotDotDotToken) return { reason: `${name} takes its props as a rest parameter, which has no place for the keys`, cause: 'whole' };
  const pattern = parameter.name;
  if (pattern.kind === k.ObjectBindingPattern) {
    const binding = bindingOf(mod, KEYS_BINDING);
    const elements = (pattern as Ast.ObjectBindingPattern).elements;
    const rest = elements.find((element) => !!element.dotDotDotToken);
    const last = elements.at(-1);
    const text = `${KEYS_PROP}: ${binding}`;
    const edit = rest
      ? { start: rest.getStart(mod.sourceFile), end: rest.getStart(mod.sourceFile), text: `${text}, ` }
      : last
        ? { start: last.end, end: last.end, text: `, ${text}` }
        : { start: pattern.getStart(mod.sourceFile) + 1, end: pattern.getStart(mod.sourceFile) + 1, text: ` ${text} ` };
    return { read: binding, edits: [edit] };
  }
  if (pattern.kind !== k.Identifier) return { reason: `${name} takes its props apart as a list`, cause: 'whole' };
  const symbol = symbolAt(mod, pattern);
  if (!symbol) return { reason: `the compiler cannot follow the props of ${name}`, cause: 'whole' };
  for (const handle of symbolReferences(mod, symbol)) {
    const reference = handle.resolve();
    if (!reference || same(reference, pattern)) continue;
    const parent = reference.parent;
    const read = parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) &&
      same((parent as Ast.PropertyAccessExpression).expression, reference) && !(isAssignment(mod, parent.parent!) && same(parent.parent.left, parent));
    if (read) continue;
    // `const { todo, count } = props` reads the props it names; with a rest element the rest would hold the keys.
    const taken = parent?.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, reference) && (parent as Ast.VariableDeclaration).name.kind === k.ObjectBindingPattern
      ? ((parent as Ast.VariableDeclaration).name as Ast.ObjectBindingPattern).elements
      : undefined;
    if (taken && !taken.some((element) => !!element.dotDotDotToken)) continue;
    if (taken) {
      return { reason: `${name} takes the rest of its props in its body ("${textOf(mod, parent!)}"), which would take the keys along: destructure the props in the parameter list instead`, cause: 'whole' };
    }
    return { reason: `${name} hands its props object on as a whole ("${textOf(mod, parent ?? reference)}"), which would take the keys along: destructure the props it uses instead`, cause: 'whole' };
  }
  return { read: `${(pattern as Ast.Identifier).text}.${KEYS_PROP}`, edits: [] };
}

/**
 * What compiled code of this module does with the response keys sites pass (see `KeyPlan`
 * in link.ts): each JSX element with keys of its own passes them as a constant, and each
 * function that is passed keys takes them, reads the keys of the fields whose arguments
 * it is passed through them, and passes them on where it passes those arguments on.
 */
export function keyRewrites(mod: ModuleAnalysis, sites: KeySites): KeyRewrites {
  const edits: Edit[] = [];
  const lookups = new Map<string, string>();
  const reads = new Map<string, string>();
  const passed = new Map<number, string>();
  for (const [name, taker] of sites.takers) {
    const fragment = mod.fragments.get(name);
    if (!fragment) continue;
    const parameter = keyParameter(mod, fragment);
    if ('reason' in parameter) continue;
    for (const edit of parameter.edits) if (!edits.some((other) => other.start === edit.start && other.text === edit.text)) edits.push(edit);
    reads.set(name, parameter.read);
    for (const element of taker.forwards) passed.set(element, parameter.read);
    for (const read of mod.checkedReads.values()) {
      if (!read.roots.has(name) || !taker.keys.has(read.key)) continue;
      lookups.set(keyOf(read.access), parameter.read);
    }
  }
  for (const element of new Set([...sites.constants.keys(), ...passed.keys()])) {
    const constant = sites.constants.get(element);
    const literal = constant && JSON.stringify(Object.fromEntries([...constant].sort(([a], [b]) => (a < b ? -1 : 1))));
    const through = passed.get(element);
    const value = through && literal ? `${through} ?? ${literal}` : through ?? literal!;
    edits.push({ start: element, end: element, text: ` ${KEYS_PROP}={${value}}` });
  }
  return { edits, lookups };
}

/**
 * The `$parts` prop of each `<Later>` element with fragment sites inside it (see `LaterSite`): for
 * each, its label, the value it is reached from, evaluated as compiled code evaluates it (`edits`:
 * what `rewrites()` returned), the path from there, and the response keys that tell it arrived.
 */
export function laterEdits(mod: ModuleAnalysis, edits: readonly Edit[], keysOf: (site: LaterSite) => readonly (readonly string[])[]): Edit[] {
  const byElement = new Map<number, LaterSite[]>();
  for (const site of mod.laterSites) {
    if ('reason' in site.of) continue;
    byElement.set(site.later.attributes, [...(byElement.get(site.later.attributes) ?? []), site]);
  }
  const out: Edit[] = [];
  for (const [at, sites] of byElement) {
    const entries = sites.map((site) => {
      // The label is qualified by this module's name (`<Function>_<Component>`).
      mod.namesWritten.add(mod.file);
      const of = site.of as Exclude<LaterSite['of'], { reason: string }>;
      const path = of.path.length ? `, path: ${JSON.stringify(of.path)}` : '';
      return `{ label: ${JSON.stringify(site.label)}, of: ${textWithEdits(mod, of.start, of.end, edits)}${path}, has: ${JSON.stringify(keysOf(site))} }`;
    });
    out.push({ start: at, end: at, text: ` ${LATER_PROP}={[${entries.join(', ')}]}` });
  }
  return out;
}

/** The reads `rewrites(..., true)` checks: those with hoisted arguments that compile to a response key. */
function checkedAt(mod: ModuleAnalysis): CheckedRead[] {
  return [...mod.checkedReads.values()].filter((read) => mod.aliasEdits.has(keyOf(read.access)));
}

/** The imports of the runtime's `again` and `isTemporaryKey` when a `startQuery(todo)` compiles to them. */
export function againDeclarations(mod: ModuleAnalysis, runtime: string): string {
  if (!mod.usesAgain) return '';
  return `import { again as ${bindingOf(mod, AGAIN_BINDING)}, isTemporaryKey as ${bindingOf(mod, IS_TEMPORARY_BINDING)} } from ${JSON.stringify(runtime)};`;
}

/** What compiled code that `rewrites(..., true)` returned declares at the top of the module; without `verify`, only what the guard is told. */
export function verifyDeclarations(mod: ModuleAnalysis, runtime: string, verify: boolean): string {
  const from = JSON.stringify(runtime);
  const names = !verify ? [] : [
    ...(checkedAt(mod).length ? [`verifyArguments as ${bindingOf(mod, VERIFY_BINDING)}`] : []),
    ...(mod.checksHeld ? [`verifyHeld as ${bindingOf(mod, HELD_BINDING)}`] : []),
  ];
  let out = names.length ? `import { ${names.join(', ')} } from ${from};` : '';
  if (mod.holdsReceiver) out += `let ${bindingOf(mod, RECEIVER_BINDING)};`;
  if (mod.ownFields.size) {
    const tell = bindingOf(mod, OWN_BINDING);
    out += `import { ownFields as ${tell} } from ${from};${tell}(${[...mod.ownFields].sort().map((name) => JSON.stringify(name)).join(', ')});`;
  }
  return out;
}

/**
 * A name compiled code introduces (`$tactiqlVerify`, an artifact, a page parameter),
 * unique in this module: the name itself, or with a `$1`, `$2` suffix when the source
 * uses it (as a parameter, a declaration, anywhere), so it is never shadowed and never
 * declared twice. Names are compared as they are decoded: `$tactiql\u0056erify` is
 * `$tactiqlVerify`. Escapes are decoded everywhere, strings and comments included, which
 * at worst picks a suffix that was not needed.
 */
export function bindingOf(mod: ModuleAnalysis, base: string): string {
  let name = mod.bindings.get(base);
  if (name) return name;
  const taken = new Set(mod.bindings.values());
  const text = (mod.decoded ??= mod.sourceFile.text.replace(/\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/g, (escape, braced?: string, short?: string) => {
    const code = Number.parseInt(braced ?? short!, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : escape;
  }));
  const used = (candidate: string) =>
    taken.has(candidate) || new RegExp(`(?<![\\w$])${candidate.replace(/\$/g, '\\$')}(?![\\w$])`).test(text);
  name = base;
  for (let index = 1; used(name); index++) name = `${base}$${index}`;
  mod.bindings.set(base, name);
  return name;
}

/** The binding compiled code declares for an operation's artifact. */
export function artifactBindingOf(mod: ModuleAnalysis, operation: OperationIR): string {
  return bindingOf(mod, artifactBinding(operation));
}

/** Whether the operation is the pages operation of a `startPages()` call. */
export function isPages(mod: ModuleAnalysis, operation: OperationIR): boolean {
  return mod.operationMeta.get(operation)?.pages?.kind === 'pages';
}

/** Whether the operation is a feed's page: `startPages(page, next)` or a `definePages()` definition. */
export function isFeed(mod: ModuleAnalysis, operation: OperationIR): boolean {
  const pages = mod.operationMeta.get(operation)?.pages;
  return pages?.kind === 'pages' || (pages?.kind === 'definition' && pages.next !== undefined);
}

/** Whether `operation` is the pages operation of a feed read from its end (`{ previous }`). */
export function isPreviousFeed(mod: ModuleAnalysis, operation: OperationIR): boolean {
  return isFeed(mod, operation) && mod.operationMeta.get(operation)?.pages?.previous === true;
}

/** The `stableUnder` of a `startPages()` call's options, as written (see `PagesMeta`). */
export function stableUnderOf(mod: ModuleAnalysis, operation: OperationIR): readonly string[] | 'none' | 'unknown' | undefined {
  const pages = mod.operationMeta.get(operation)?.pages;
  return pages?.kind === 'pages' ? pages.stableUnder : undefined;
}

/**
 * The development check of a read whose arguments hoist values: `q.todos({ limit: p.n })`
 * compiles to `q[$tactiqlVerify(q, "todos_ab12cd34", roots, paths, { limit: p.n })]`
 * instead of `q.todos_ab12cd34`. The argument object is evaluated where the source
 * evaluates it, after the receiver and only when an optional chain gets that far, and
 * the runtime compares its values with the variables the operation was started with,
 * on the receiver itself: the check belongs to this read and no other. A receiver that
 * is not a plain name is evaluated once, into `$tactiqlReceiver`:
 * `($tactiqlReceiver = q.todo({ id }))[$tactiqlVerify($tactiqlReceiver, ...)]`. Parentheses
 * and type assertions around the callee (`(q.todos as T)(...)`) only go away.
 */
function verifyEdit(mod: ModuleAnalysis, read: CheckedRead, inner: readonly Edit[]): Edit {
  const k = mod.kind;
  const { access, call, key } = read;
  const text = (node: Ast.Node) => textWithEdits(mod, node.getStart(mod.sourceFile), node.end, inner);
  const receiver = (access as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).expression;
  const plain = skipOuter(mod, receiver);
  const named = plain.kind === k.Identifier || plain.kind === k.ThisKeyword;
  const held = named ? textOf(mod, plain) : bindingOf(mod, RECEIVER_BINDING);
  const first = call.arguments[0];
  // An operation by its name; a fragment with the places of the receiver inside it.
  const sorted = [...read.roots].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const roots = sorted.map(([name, places]) => (places.size ? [name, ...[...places].sort()] : name));
  // Each is named after the module that declares it.
  for (const file of read.rootFiles) mod.namesWritten.add(file);
  const binding = mod.lookups.get(keyOf(access));
  const keyText = binding === undefined ? JSON.stringify(key) : lookupText(binding, key);
  const check = `${bindingOf(mod, VERIFY_BINDING)}(${held}, ${keyText}, ${JSON.stringify(roots)}, ${JSON.stringify(checkedPaths(read, sorted.map(([name]) => name)))}, ${first ? text(first) : 'undefined'})`;
  let index = check;
  if (access.kind === k.ElementAccessExpression) {
    const argument = (access as Ast.ElementAccessExpression).argumentExpression;
    // A key with effects still runs first, as in the source.
    if (!isPure(mod, argument)) index = `(${text(argument)}, ${check})`;
  }
  const optional = !!(access as Ast.PropertyAccessExpression).questionDotToken;
  if (named && same(call.expression, access)) {
    return { start: receiver.end, end: call.end, text: `${optional ? '?.' : ''}[${index}]` };
  }
  const start = call.expression.getStart(mod.sourceFile);
  if (named) return { start, end: call.end, text: `${text(receiver)}${optional ? '?.' : ''}[${index}]` };
  // In parentheses the receiver ends an optional chain it is part of (`a?.b.todos()`):
  // `?.` carries the short circuit on to the rest of the chain.
  mod.holdsReceiver = true;
  const chained = optional || inOptionalChain(mod, receiver);
  return { start, end: call.end, text: `(${held} = ${text(receiver)})${chained ? '?.' : ''}[${index}]` };
}

/** Whether an expression is part of an optional chain: `a?.b`, `a?.b.c!`, `a?.()`. */
function inOptionalChain(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const k = mod.kind;
  for (let node = expression; ; ) {
    if (node.kind === k.NonNullExpression) node = (node as Ast.NonNullExpression).expression;
    else if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.CallExpression) {
      if ((node as Ast.PropertyAccessExpression).questionDotToken) return true;
      node = (node as Ast.PropertyAccessExpression).expression;
    } else return false;
  }
}

/**
 * `startQuery(options?)` becomes `startQuery(artifact, variables, options)`, and
 * `startPages(page, next)` becomes `startPages(artifact, variablesOf, page, next)`,
 * where `variablesOf` computes a page's variables from its page parameter (the
 * default when undefined) and hands back the parameter, defaulted. Arguments the
 * source passes stay where they are, with any rewrites inside them.
 */
function queryEdit(mod: ModuleAnalysis, operation: OperationIR, variables: readonly VariableDef[]): Edit[] {
  const meta = mod.operationMeta.get(operation)!;
  const binding = artifactBindingOf(mod, operation);
  // `startQuery(todo, options)`: `$again(startQuery, artifact, variables, path, keys, todo, options)`, the
  // object and the options left where they are written (see the runtime's again.ts).
  if (meta.keyed) {
    const path = keyedPath(mod, operation);
    if (!path) return [];
    const object = `{ ${variables.map((variable) => `${variable.name}: ${variable.expr}`).join(', ')} }`;
    const callee = mod.sourceFile.text.slice(meta.call.expression.getStart(mod.sourceFile), meta.call.expression.end);
    const again = `${bindingOf(mod, AGAIN_BINDING)}(${callee}, ${binding}, ${object}, ${JSON.stringify(path.path)}, ${JSON.stringify(path.keys)}, `;
    // `startQuery(holder.todo, options)`: the object and the options are evaluated once, in their order, as written,
    // and handed to a function that reads the keys off the object's binding: `((o, ...rest) => $again(..., { id: o.id }, ..., o, ...rest))(holder.todo, options)`.
    const once = meta.keyed.once;
    const rest = once && bindingOf(mod, '$tactiql_rest');
    return [{
      start: meta.call.getStart(mod.sourceFile),
      end: meta.keyed.source.getStart(mod.sourceFile),
      text: once ? `((${once}, ...${rest}) => ${again}${once}, ...${rest}))(` : again,
    }];
  }
  const paramName = bindingOf(mod, PAGE_PARAM);
  // A page is requested later (loadMore): ambient values (a context, a signal) are read as
  // the component renders, and each page gets what the first one was requested with.
  const captured = meta.pages?.kind === 'pages' ? variables.filter((variable) => variable.ambient) : [];
  const capturedName = (variable: VariableDef) => bindingOf(mod, `$tactiql_ambient_${variable.name}`);
  const object = variables.length
    ? `{ ${variables.map((variable) => `${variable.name}: ${captured.includes(variable) ? capturedName(variable) : variable.expr}`).join(', ')} }`
    : undefined;
  const next = meta.pages ? meta.call.arguments[0] : meta.options;
  if (!next) return [{ start: operation.argsStart, end: operation.end, text: `(${binding}${object ? `, ${object}` : ''})` }];
  let text = object ?? 'undefined';
  if (meta.pages) {
    // The page parameter is `$tactiql_param` here (or a fresh name, see `bindingOf`), and the names it binds are renamed
    // (see `pageParamText`), so the values the component captures keep their names.
    const param = meta.pages.param;
    const entries = object ?? '{}';
    const bindings: string[] = [];
    const bind = (parameter: Ast.ParameterDeclaration) => {
      const pattern = parameter.name;
      const renamed = textWithEdits(mod, pattern.getStart(mod.sourceFile), pattern.end, pageParamEdits(mod, pattern));
      bindings.push(`const ${renamed} = ${paramName};`);
    };
    if (param && param.name.kind !== mod.kind.Identifier) bind(param);
    const nextParam = meta.pages.next?.parameters[1];
    if (nextParam && mod.nextBound.has(meta.pages)) bind(nextParam);
    // A definition's read takes the argument as resolved here: its defaults, and those
    // inside its destructuring, are evaluated once per run, and what is read is what was sent.
    // (A feed definition's `param` is its page parameter, as for `startPages()`.)
    const feed = meta.pages.kind === 'definition' && !!meta.pages.next;
    const definition = meta.pages.kind === 'definition' && !feed && param && param.name.kind !== mod.kind.Identifier;
    const resolved = definition
      ? `{ ${namesBound(mod, param.name).map((name) => `${name.text}: ${pageParamText(mod, name)}`).join(', ')} }`
      : paramName;
    if (!param) {
      // An ad-hoc query's read gets what its callback captures as of the call (see `adhocCaptures`).
      const captured = meta.pages.kind === 'adhoc' ? adhocCaptures(mod, meta.pages.page) : [];
      const values = captured.map(({ name, value }) => (value === name ? name : `${name}: ${value}`));
      // Its variables are sent when the client gets to them: an input object or a list is copied as the call makes it,
      // so a change to one while the request is in flight changes neither what is sent nor what the read is checked against.
      const sent = meta.pages.kind === 'adhoc' && variables.length
        ? `{ ${variables.map((variable) => `${variable.name}: ${inputCopy(mod, variable.expr, inputTypeOf(mod, variable.type))}`).join(', ')} }`
        : entries;
      text = `() => [${sent}, ${captured.length ? `{ ${values.join(', ')} }` : 'undefined'}]`;
    } else {
      // A feed definition's argument keeps its name and default: its variables take it after the page parameter.
      const arg = feed ? meta.pages.arg : undefined;
      const head = `${paramName}${mod.sourceFile.text.slice(param.name.end, param.end)}${arg ? `, ${textOf(mod, arg)}` : ''}`;
      text = bindings.length
        ? `(${head}) => { ${bindings.join(' ')} return [${entries}, ${resolved}]; }`
        : `(${head}) => [${entries}, ${resolved}]`;
    }
  }
  if (meta.pages?.kind === 'definition' && meta.pages.next) {
    // A feed definition: what `startPages(definition, arg)` and the api read page by page
    // (see the runtime's `CompiledFeedDefinition`). The page function takes the page
    // parameter, then the argument, as written.
    const arity = meta.pages.arg ? 1 : 0;
    const page = meta.pages.page;
    const second = meta.pages.next;
    return [
      { start: meta.call.getStart(mod.sourceFile), end: page.getStart(mod.sourceFile), text: `{ artifact: ${binding}, arity: ${arity}, variables: ${text}, read: ` },
      { start: page.end, end: second.getStart(mod.sourceFile), text: meta.pages.previous ? ', previous: ' : ', next: ' },
      { start: second.end, end: meta.call.end, text: ', pages: true }' },
    ];
  }
  if (meta.pages?.kind === 'definition') {
    // Plain data, so that a module of definitions imports no runtime: what every way of
    // running the definition reads (see the runtime's `CompiledDefinition`).
    const arity = meta.pages.page.parameters.length > 1 ? 1 : 0;
    const param = meta.pages.param;
    return [
      { start: meta.call.getStart(mod.sourceFile), end: next.getStart(mod.sourceFile), text: `{ artifact: ${binding}, arity: ${arity}, variables: ${text}, read: ` },
      ...(param && (hasDefaults(mod, param) || param.name.kind !== mod.kind.Identifier) ? [resolvedParamEdit(mod, param)] : []),
      { start: next.end, end: meta.call.end, text: ' }' },
    ];
  }
  if (captured.length) text = `((${captured.map(capturedName).join(', ')}) => ${text})(${captured.map((variable) => variable.expr).join(', ')})`;
  const adhoc = meta.pages?.kind === 'adhoc' ? capturesEdit(mod, meta.pages.page) : [];
  return [{ start: operation.argsStart, end: next.getStart(mod.sourceFile), text: `(${binding}, ${text}, ` }, ...adhoc];
}

