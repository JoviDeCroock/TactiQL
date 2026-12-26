/**
 * Which parameter of the function around it a value is read from, and along which path (`paramPathOf`): through items
 * of lists, held components, getters and the functions a list or object of the project holds.
 */
import type { Passed } from '../analysis-results.ts';
import type { CalleeTarget, CallLike, FnNode, GetterReader, ParamPath, PropertyValues } from '../analysis-types.ts';
import { ELEMENT, ELEMENT_PARAMETERS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isFnNode, isFunctionLiteral, isWrapper, literalKey, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { isListValue } from '../resolution/member-types.ts';
import { calleeTarget, hookName } from '../returns/settled-bindings.ts';
import { declarationOf, prefetchSymbols, typeAt } from '../checker-access.ts';
import { isConstName } from '../bindings/assignments.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { shortText } from '../provenance.ts';
import { constraintOf, withoutNullish } from './expected-types.ts';
import { unseenFields } from '../packages/unnamed-fields.ts';
import { isLoose } from '../packages/selected-types.ts';
import { isGenericData, recordSlots } from '../owners/record-slots.ts';
import { functionsCalled, mayBeProjectFunction } from './function-values.ts';
import { changedAt } from '../spreads/picked-values.ts';
import { spreadEach } from './called-values.ts';
import { argumentsAt, callbacksIn, reportTooManyHops } from './bound-callbacks.ts';
import { sink } from '../packages/sinks.ts';
import { boundOf } from '../places/called-writes.ts';
import { membersNamed } from './member-writes.ts';
import { computedNames } from '../places/passed-arguments.ts';
import { thisOwner } from '../module/captures.ts';
import { isGlobalObject, objectValues, propertyValues } from '../spreads/held-values.ts';

// ---------------------------------------------------------------------------
// Callbacks: functions handed to project code that calls them with schema data
// ---------------------------------------------------------------------------

/**
 * The parameter of the function around an expression that it is, as a path: a
 * parameter, `props.onSelect`, `onSelect` destructured from props, or a `const` holding
 * one (`const { onSelect } = props`, `useCallback(onSelect, [onSelect])`). Syntax only,
 * so it works in functions without fragments too.
 */
export function paramPathOf(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): ParamPath | undefined {
  const k = mod.kind;
  if (depth > 8) return undefined;
  const node = skipOuter(mod, expression);
  if (node.kind === k.PropertyAccessExpression) {
    const access = node as Ast.PropertyAccessExpression;
    const base = paramPathOf(mod, access.expression, depth + 1);
    return base && { ...base, path: [...base.path, access.name.text] };
  }
  if (node.kind === k.ElementAccessExpression) {
    // `options['onDone']`: a literal key is a name like any other; `columns[i]`, any element.
    const access = node as Ast.ElementAccessExpression;
    const key = literalKey(mod, access.argumentExpression);
    const segment = key ?? (isListValue(mod, access.expression) ? ELEMENT : undefined);
    const base = segment === undefined ? undefined : paramPathOf(mod, access.expression, depth + 1);
    return base && { ...base, path: [...base.path, segment!] };
  }
  if (node.kind === k.CallExpression) {
    const call = node as Ast.CallExpression;
    const passed = call.arguments[0];
    return passed && hookName(mod, skipOuter(mod, call.expression)) === 'useCallback' ? paramPathOf(mod, passed, depth + 1) : undefined;
  }
  if (node.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  if (!declaration || declaration.getSourceFile().fileName !== mod.file) return undefined;
  return paramPathAt(mod, declaration, depth + 1);
}

/**
 * The parameter of `fn` (and the names below it) an expression reads: as `paramPathOf`,
 * and also for a constructor, whose parameters `paramPathOf` does not know
 * (`constructor(callback) { callback(); }`).
 */
export function ownParamPath(mod: ModuleAnalysis, expression: Ast.Node, fn: FnNode): { index: number; path: readonly string[] } | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  const param = node.kind === k.ElementAccessExpression ? elementParamPath(mod, node as Ast.ElementAccessExpression) : paramPathOf(mod, node);
  if (param) return same(param.fn, fn) ? { index: param.index, path: param.path } : undefined;
  if ((fn as Ast.Node).kind !== k.Constructor) return undefined;
  const path: string[] = [];
  let base = node;
  while (base.kind === k.PropertyAccessExpression || base.kind === k.ElementAccessExpression) {
    const name = base.kind === k.PropertyAccessExpression ? (base as Ast.PropertyAccessExpression).name.text : literalKey(mod, (base as Ast.ElementAccessExpression).argumentExpression);
    if (name === undefined) return undefined;
    path.unshift(name);
    base = skipOuter(mod, (base as Ast.PropertyAccessExpression).expression);
  }
  if (base.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, base);
  if (declaration?.kind !== k.Parameter || !same(declaration.parent, fn) || (declaration as Ast.ParameterDeclaration).dotDotDotToken) return undefined;
  if ((declaration as Ast.ParameterDeclaration).name.kind !== k.Identifier) return undefined;
  return { index: fn.parameters.indexOf(declaration as Ast.ParameterDeclaration), path };
}

/** `options['onDone']`: a literal key on a parameter path. */
function elementParamPath(mod: ModuleAnalysis, access: Ast.ElementAccessExpression): ParamPath | undefined {
  const key = literalKey(mod, access.argumentExpression);
  const base = key === undefined ? undefined : paramPathOf(mod, access.expression);
  return base && { ...base, path: [...base.path, key!] };
}

function paramPathAt(mod: ModuleAnalysis, declaration: Ast.Node, depth: number): ParamPath | undefined {
  const k = mod.kind;
  if (depth > 8) return undefined;
  if (declaration.kind === k.Parameter) {
    const fn = declaration.parent;
    if (!isFnNode(mod, fn) || (declaration as Ast.ParameterDeclaration).dotDotDotToken) return undefined;
    const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
    if (index < 0) return undefined;
    // `columns.map((column) => ...)`: an element of the list, when the list is a parameter path.
    return elementOfParam(mod, fn, index, depth) ?? { fn, index, path: [] };
  }
  if (declaration.kind === k.VariableDeclaration && declaration.parent?.kind === k.VariableDeclarationList &&
      declaration.parent.parent?.kind === k.ForOfStatement && isConstName(mod, (declaration as Ast.VariableDeclaration).name)) {
    // `for (const column of columns)`
    const loop = declaration.parent.parent as Ast.ForOfStatement;
    if (!isListValue(mod, loop.expression)) return undefined;
    const base = paramPathOf(mod, loop.expression, depth + 1);
    return base && { ...base, path: [...base.path, ELEMENT] };
  }
  if (declaration.kind === k.VariableDeclaration) {
    const variable = declaration as Ast.VariableDeclaration;
    if (!variable.initializer || !isConstName(mod, variable.name)) return undefined;
    return paramPathOf(mod, variable.initializer, depth + 1);
  }
  if (declaration.kind !== k.BindingElement || declaration.parent.kind !== k.ObjectBindingPattern) return undefined;
  const element = declaration as Ast.BindingElement;
  // `...rest` is the same object, less some properties.
  const segment = element.dotDotDotToken ? undefined : nameOfProperty(mod, element.propertyName ?? element.name);
  if (!element.dotDotDotToken && segment === undefined) return undefined;
  // `const { render = renderText } = props`: what the callers pass or its default, as `props.render ?? renderText` (see `boundValues`).
  // (A default in the parameter's own pattern is its callers' to run: see `parameterDefault`.)
  if (element.initializer && bindingRoot(mod, element).kind === k.VariableDeclaration && mod.facts.callSignaturesOf(typeAt(mod, element.initializer)).length) return undefined;
  const base = paramPathAt(mod, element.parent.parent, depth + 1);
  return base && (segment === undefined ? base : { ...base, path: [...base.path, segment] });
}

/** The declaration a name of a pattern is in: a variable or a parameter. */
function bindingRoot(mod: ModuleAnalysis, element: Ast.Node): Ast.Node {
  let at = element;
  while (at.kind === mod.kind.BindingElement) at = at.parent.parent;
  return at;
}

/** For a callback of an array method on a parameter path (`props.columns.map((column) => ...)`), the element its parameter gets. */
function elementOfParam(mod: ModuleAnalysis, fn: FnNode, index: number, depth: number): ParamPath | undefined {
  if (!isFunctionLiteral(mod, fn)) return undefined;
  let holder: Ast.Node = fn;
  while (holder.parent && isWrapper(mod, holder.parent)) holder = holder.parent;
  const call = holder.parent;
  if (call?.kind !== mod.kind.CallExpression || !same((call as Ast.CallExpression).arguments[0], holder)) return undefined;
  const member = calleeMember(mod, (call as Ast.CallExpression).expression);
  if (!member?.name || !Object.hasOwn(ELEMENT_PARAMETERS, member.name) || !ELEMENT_PARAMETERS[member.name]!.includes(index) ||
      !isListValue(mod, member.receiver)) return undefined;
  const base = paramPathOf(mod, member.receiver, depth + 1);
  return base && { ...base, path: [...base.path, ELEMENT] };
}

/**
 * The parameters of a function type that take schema data of fixed types
 * (`(todo: Todo) => void`, `(info: { item: Todo }) => ...`): what a function passed for
 * it reads of them can only be known from its own code. Parameters typed generically
 * (`(item: T) => ...`) or only structurally (`Pick<Todo, 'id'>`) are not among them.
 */
/**
 * The components a const of an enclosing function or the module holds, by name, found among the statements (for a
 * message): `const Alias = Row` holds Row; `const Row = rows[density] ?? Compact` the components of `rows` written out and
 * Compact. Undefined when `name` is not such a const.
 */
export function heldComponents(mod: ModuleAnalysis, name: string, from: Ast.Node): { text: string; names: string[] } | undefined {
  const k = mod.kind;
  const constIn = (statements: readonly Ast.Statement[], wanted: string): Ast.Expression | undefined => {
    for (const statement of statements) {
      if (statement.kind !== k.VariableStatement) continue;
      const declarationList = (statement as Ast.VariableStatement).declarationList;
      if (!(declarationList.flags & mod.host.backend.ast.NodeFlags.Const)) continue;
      for (const declaration of declarationList.declarations) {
        if (declaration.name.kind === k.Identifier && textOf(mod, declaration.name) === wanted) return declaration.initializer;
      }
    }
    return undefined;
  };
  let initializer: Ast.Expression | undefined;
  for (let scope: Ast.Node | undefined = from.parent; scope && !initializer; scope = scope.parent) {
    if (scope.kind === k.Block || scope.kind === k.SourceFile) initializer = constIn((scope as Ast.Block).statements, name);
  }
  if (!initializer) return undefined;
  const value = skipOuter(mod, initializer);
  if (value.kind === k.ArrowFunction || value.kind === k.FunctionExpression || value.kind === k.CallExpression) return undefined;
  const names = new Set<string>();
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.Identifier) {
      const text = textOf(mod, node);
      if (/^[A-Z]/.test(text)) names.add(text);
      // An object of the module written out (`rows` of `rows[density]`): the components it holds.
      const object = constIn(mod.sourceFile.statements, text);
      if (object && skipOuter(mod, object).kind === k.ObjectLiteralExpression) {
        for (const property of (skipOuter(mod, object) as Ast.ObjectLiteralExpression).properties) {
          const held = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? property.name : undefined;
          if (held?.kind === k.Identifier && /^[A-Z]/.test(textOf(mod, held))) names.add(textOf(mod, held));
        }
      }
      return;
    }
    // Not the key of a read by key, nor a property name.
    if (node.kind === k.ElementAccessExpression) return visit((node as Ast.ElementAccessExpression).expression);
    if (node.kind === k.PropertyAccessExpression) return visit((node as Ast.PropertyAccessExpression).expression);
    node.forEachChild(visit);
  };
  visit(value);
  return { text: shortText(mod, initializer), names: [...names] };
}

/** `Pick<Todo, 'id' | 'text'>` of the data a function of this type is called with, for messages. */
export function pickOf(mod: ModuleAnalysis, declared: Sync.Type): string {
  const callable = withoutNullish(mod, constraintOf(mod, declared));
  const index = fixedDataParameters(mod, declared)[0];
  const signature = index === undefined ? undefined : mod.facts.callSignaturesOf(callable)[0];
  const typename = signature ? mod.facts.carried(mod.facts.parameterType(signature, index!))[0] : undefined;
  return typename ? `Pick<${typename}, ${unseenFields().map((field) => `'${field}'`).join(' | ')}>` : 'a type with the fields it reads';
}

/**
 * A function picked by a key from a const of this module holding an object written out (`handlers[kind]!`), found by its
 * name among the module's statements (for a message), with whether the const has a type of its own (`Record<string, ...>`).
 */
export function pickedFromWritten(mod: ModuleAnalysis, node: Ast.Node): { object: string; key: string; typed: boolean } | undefined {
  const k = mod.kind;
  let inner = node;
  while (inner.kind === k.NonNullExpression || inner.kind === k.ParenthesizedExpression) inner = (inner as Ast.NonNullExpression).expression;
  if (inner.kind !== k.ElementAccessExpression) return undefined;
  const access = inner as Ast.ElementAccessExpression;
  const object = skipOuter(mod, access.expression);
  if (object.kind !== k.Identifier) return undefined;
  const name = textOf(mod, object);
  for (const statement of mod.sourceFile.statements) {
    if (statement.kind !== k.VariableStatement) continue;
    const declarationList = (statement as Ast.VariableStatement).declarationList;
    if (!(declarationList.flags & mod.host.backend.ast.NodeFlags.Const)) continue;
    for (const declaration of declarationList.declarations) {
      if (declaration.name.kind !== k.Identifier || textOf(mod, declaration.name) !== name) continue;
      if (!declaration.initializer || skipOuter(mod, declaration.initializer).kind !== k.ObjectLiteralExpression) return undefined;
      return { object: name, key: textOf(mod, skipOuter(mod, access.argumentExpression)), typed: !!declaration.type };
    }
  }
  return undefined;
}

export function fixedDataParameters(mod: ModuleAnalysis, type: Sync.Type): readonly number[] {
  const { TypeFlags } = mod.host.backend.sync;
  const callable = withoutNullish(mod, constraintOf(mod, type));
  if (!(callable.flags & (TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection)) || isLoose(mod, callable)) return [];
  const out = new Set<number>();
  for (const signature of mod.facts.callSignaturesOf(callable)) {
    signature.parameters.forEach((_, index) => {
      const expected = mod.facts.parameterType(signature, index);
      if (isGenericData(mod, expected) || isLoose(mod, expected)) return;
      if (mod.facts.carried(expected).length || recordSlots(mod, expected).length) out.add(index);
    });
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * A call of a function held in an item of a list that is no parameter, with schema data
 * of fixed types: `columns.map((column) => column.cell(todo))`, `for (const column of
 * columns) column.cell(todo)`, where `columns` is a `const` of this module or another
 * that holds a list written out. `list` is that list, `path` the way to the function
 * from it.
 */
export function registryCall(mod: ModuleAnalysis, node: CallLike): { list: Ast.Node; path: readonly string[]; fixed: readonly number[] } | undefined {
  const k = mod.kind;
  if (node.kind !== k.CallExpression) return undefined;
  const callee = (node as Ast.CallExpression).expression;
  const names: string[] = [];
  let base = skipOuter(mod, callee);
  while (base.kind === k.PropertyAccessExpression || base.kind === k.ElementAccessExpression) {
    const name = base.kind === k.PropertyAccessExpression
      ? (base as Ast.PropertyAccessExpression).name.text
      : literalKey(mod, (base as Ast.ElementAccessExpression).argumentExpression);
    if (name === undefined) return undefined;
    names.unshift(name);
    base = skipOuter(mod, (base as Ast.PropertyAccessExpression).expression);
  }
  if (!names.length || base.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, base);
  let list: Ast.Node | undefined;
  if (declaration?.kind === k.Parameter) {
    const fn = declaration.parent;
    if (!isFunctionLiteral(mod, fn)) return undefined;
    const index = (fn as FnNode).parameters.findIndex((parameter) => same(parameter, declaration));
    let holder: Ast.Node = fn;
    while (holder.parent && isWrapper(mod, holder.parent)) holder = holder.parent;
    const call = holder.parent;
    if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], holder)) return undefined;
    const member = calleeMember(mod, (call as Ast.CallExpression).expression);
    if (!member?.name || !Object.hasOwn(ELEMENT_PARAMETERS, member.name) || !ELEMENT_PARAMETERS[member.name]!.includes(index)) return undefined;
    list = member.receiver;
  } else if (declaration?.kind === k.VariableDeclaration && declaration.parent?.parent?.kind === k.ForOfStatement) {
    list = (declaration.parent.parent as Ast.ForOfStatement).expression;
  }
  if (!list || !isListValue(mod, list) || paramPathOf(mod, list)) return undefined;
  // Only a list the compiler can see the items of: a `const` of the project holding one written out.
  const held = skipOuter(mod, list);
  const variable = held.kind === k.Identifier ? declarationOf(mod, held) : undefined;
  if (variable?.kind !== k.VariableDeclaration) return undefined;
  const fixed = fixedDataParameters(mod, typeAt(mod, callee));
  return fixed.length ? { list, path: [ELEMENT, ...names], fixed } : undefined;
}

/** `registryCall`: the fragments of each function the list holds there are spread on what is passed, as `spreadBinders` does. */
export function spreadRegistry(mod: ModuleAnalysis, call: Ast.CallExpression, registry: { list: Ast.Node; path: readonly string[]; fixed: readonly number[] }): void {
  const found = functionsAlong(mod, registry.list, registry.path);
  const fns = [...found.fns];
  let unknown = found.unknown;
  let far = false;
  // `columns.map((c) => ({ ...c, id: c.title }))`: the functions of the list the callback is given.
  for (const param of found.params) {
    const binders = mod.host.bindersOf(param.fn, param.index, param.path);
    fns.push(...binders.fns);
    unknown ??= binders.unknown;
    far ||= binders.overflow;
  }
  if (unknown && !mayBeProjectFunction(mod, call.expression)) unknown = undefined;
  if (unknown) {
    const list = textOf(mod, registry.list);
    const held = skipOuter(mod, registry.list);
    const declaration = held.kind === mod.kind.Identifier ? declarationOf(mod, held) : undefined;
    const writer = same(unknown, registry.list) && declaration?.kind === mod.kind.VariableDeclaration
      ? mod.host.listWriter(declaration as Ast.VariableDeclaration) : undefined;
    const why = writer
      ? changedAt(mod, list, writer, true)
      : same(unknown, registry.list) ? `"${list}" is not a list written out that nothing adds to` : `"${textOf(mod, unknown)}" in "${list}" may be any function`;
    reportAt(mod, 'error', codes.callbackUnbound, call.expression,
      `Cannot see which functions "${textOf(mod, call.expression)}" may be: it is called with schema data, and what those functions read has to ` +
      `be added to the query, but ${why}. ` +
      (writer
        ? `Write every item where "${list}" is declared and have no module add to it or change its items (\`[...${list}, more]\` makes another list instead).`
        : `Make "${list}" a const of this project that holds a list written out (nothing adds to it), with functions written in it or declared in this project.`),
      { recipe: writer ? 'write-holder-out' : 'const-written-list' });
    return;
  }
  if (far) reportTooManyHops(mod, call.expression);
  spreadFunctions(mod, call, fns, registry.fixed);
}

/**
 * A call with schema data of fixed types of each function in `fns`, the functions its
 * callee may be: the fragments of each are spread on what is passed, as `spreadBinders`
 * does, and what the declared parameter types name structurally is selected.
 */
export function spreadFunctions(mod: ModuleAnalysis, call: Ast.CallExpression, fns: readonly FnNode[], fixed: readonly number[]): void {
  spreadEach(mod, call, fns, fixed);
  const signature = mod.checker.getResolvedSignature(call);
  for (const index of fixed) {
    for (const arg of argumentsAt(mod, call, index)) sink(mod, arg, mod.facts.parameterType(signature, index), undefined);
  }
}

/**
 * The functions an expression holds at a path below it (`[ELEMENT, 'cell']` of a list
 * of columns): those `callbacksIn` finds in each value `propertyValues` follows there,
 * an element for an index of a list (`const [first] = columns`), and the values of the
 * pairs `Object.entries(object)` makes (`[key, value]`).
 */
export function functionsAlong(mod: ModuleAnalysis, start: Ast.Node, path: readonly string[], followBound = false): Passed {
  const out: Passed = { fns: [], params: [] };
  const found = valuesAlong(mod, start, path);
  for (const value of found.values) {
    let inner = callbacksIn(mod, value);
    if (followBound && !inner.fns.length && !inner.params.length) {
      const bound = boundOf(mod, value);
      // A getter can be bound or picked by destructuring. What it
      // returns still comes from the original function's body.
      inner = functionsCalled(mod, bound?.fn ?? value);
    }
    out.fns.push(...inner.fns);
    out.params.push(...inner.params);
    out.unknown ??= inner.unknown;
  }
  out.params.push(...found.params);
  out.unknown ??= found.unknown;
  return out;
}

/** A callback stored on a local name before it is called. Follow writes to
 * the same holder, including through copies. Assignments may form cycles. */
export function getterAliases(mod: ModuleAnalysis, value: Ast.Node, target: CalleeTarget | undefined): ParamPath[] {
  const k = mod.kind;
  const pending = new Set([value]);
  const params: ParamPath[] = [];
  for (const candidate of pending) {
    const member = candidate === value ? target : calleeTarget(mod, candidate);
    if (member?.receiver) {
      addGetterWrites(mod, member.receiver, member.text, pending);
      // A function literal or declaration has no initial properties. For a member
      // absent from its type, the assignments above are all it can have received here.
      if (!member.symbol && member.receiver.kind === k.Identifier) {
        const holder = declarationOf(mod, calleeTarget(mod, member.receiver)?.name ?? member.receiver);
        const initial = holder?.kind === k.VariableDeclaration && (holder as Ast.VariableDeclaration).initializer;
        if (holder?.kind === k.FunctionDeclaration || initial && isFunctionLiteral(mod, skipOuter(mod, initial))) continue;
      }
    }
    params.push(...functionsCalled(mod, candidate, pending).params);
  }
  return params;
}

/** Assignments such as holder.load = load or Object.assign(holder, { load }).
 * A computed key can write the same property as a dot access. */
export function addGetterWrites(mod: ModuleAnalysis, holder: Ast.Node, name: string | undefined, pending: Set<Ast.Node>): void {
  // A broad key can select any of the writes to this holder.
  const entries = membersNamed(mod, name ?? '');
  const named = name === undefined ? [...mod.members!.values()].flat() : entries;
  for (const entry of mod.computedWrites.length ? [...named, ...mod.computedWrites] : named) {
    if (!entry.value || !entry.local || !sameGetterHolder(mod, holder, entry.holder)) continue;
    if (entry.builtin && !entry.builtin()) continue;
    if (name !== undefined && entry.member.kind === mod.kind.ElementAccessExpression) {
      const key = (entry.member as Ast.ElementAccessExpression).argumentExpression;
      if (literalKey(mod, key) === undefined && computedNames(mod, key)?.includes(name) === false) continue;
    }
    pending.add(entry.value);
  }
}

/** Match the whole path back to a binding. A property declaration can be shared by two instances. */
function sameGetterHolder(mod: ModuleAnalysis, read: Ast.Node, written: Ast.Node): boolean {
  let seen: Set<Ast.Node> | undefined;
  for (;;) {
    if (read.kind === mod.kind.ThisKeyword && written.kind === mod.kind.ThisKeyword) return thisOwner(mod, read) === thisOwner(mod, written);
    const left = calleeTarget(mod, read);
    const right = calleeTarget(mod, written);
    if (!left || !right) return false;
    if (!left.receiver || !right.receiver) return !left.receiver && !right.receiver && !!left.symbol && left.symbol.id === right.symbol?.id;
    if (left.text !== right.text || seen?.has(read)) return false;
    (seen ??= new Set()).add(read);
    read = left.receiver;
    written = right.receiver;
  }
}

/** The getters this module passes, including a callback forwarded by another reader. */
export function getterSources(mod: ModuleAnalysis, reader: GetterReader, use: Pick<ParamPath, 'index' | 'path'>): FnNode[] {
  const owners: FnNode[] = [];
  for (const input of reader.inputs) {
    if (input.index !== use.index || input.name !== undefined && use.path[0] !== input.name) continue;
    const found = functionsAlong(mod, input.expression, input.name === undefined ? use.path : use.path.slice(1), true);
    owners.push(...found.fns);
    for (const param of found.params) owners.push(...mod.host.bindersOf(param.fn, param.index, param.path, true).fns);
  }
  return owners;
}

/** The values `functionsAlong` finds the functions of. */
export function valuesAlong(mod: ModuleAnalysis, start: Ast.Node, path: readonly string[], from = 0): PropertyValues {
  const k = mod.kind;
  const out: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
  const walk = (expression: Ast.Node, rest: readonly string[], depth: number): void => {
    if (!rest.length) {
      out.values.push(expression);
      return;
    }
    const node = skipOuter(mod, expression);
    if (depth > 8) {
      out.unknown ??= node;
      return;
    }
    const [segment, ...after] = rest as [string, ...string[]];
    if (segment === ELEMENT && node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const member = calleeMember(mod, call.expression);
      if (member?.name === 'entries' && call.arguments.length === 1 && isGlobalObject(mod, member.receiver, 'Object')) {
        // A pair: its key is a string; its value, or any of the two, a value of the object.
        const [index, ...below] = after;
        if (index === undefined || index === '0') return;
        const values = objectValues(mod, call.arguments[0]!, depth + 1);
        for (const value of values.values) walk(value, below, depth + 1);
        for (const param of values.params) out.params.push({ ...param, path: [...param.path, ...below] });
        out.unknown ??= values.unknown;
        return;
      }
      if (member?.name === 'entries' && !call.arguments.length && isListValue(mod, member.receiver)) {
        // `list.entries()`: `[index, item]`.
        const [index, ...below] = after;
        if (index === undefined || index === '0') return;
        const values = propertyValues(mod, member.receiver, ELEMENT, depth + 1);
        for (const value of values.values) walk(value, below, depth + 1);
        for (const param of values.params) out.params.push({ ...param, path: [...param.path, ...below] });
        out.unknown ??= values.unknown;
        return;
      }
    }
    const name = segment !== ELEMENT && /^\d+$/.test(segment) && isListValue(mod, node) ? ELEMENT : segment;
    const found = propertyValues(mod, node, name, depth);
    // (The classes of `new C0()`, `new C1()`, ... in a list, in one round trip: see `classesOf`.)
    if (after.length && found.values.length > 1) {
      prefetchSymbols(mod, found.values.map((value) => skipOuter(mod, value)).filter((value) => value.kind === k.NewExpression)
        .map((value) => skipOuter(mod, (value as Ast.NewExpression).expression)));
    }
    for (const value of found.values) walk(value, after, depth + 1);
    for (const param of found.params) out.params.push({ ...param, path: [...param.path, ...after] });
    out.unknown ??= found.unknown;
  };
  walk(start, path, from);
  return out;
}

/**
 * Where a name bound by a pattern or a loop takes its value from: `cell` in
 * `({ cell }) => ...` (a parameter path, which `paramPathOf` gives for an object
 * pattern and this also for an array pattern, `([key, cell]) => ...`), in `for (const
 * { cell } of columns)` or `const [first] = columns` (an expression and the path below
 * it). Undefined for any other declaration.
 */
export function bindingSource(mod: ModuleAnalysis, declaration: Ast.Node | undefined): { param: ParamPath } | { expression: Ast.Node; path: readonly string[] } | undefined {
  const k = mod.kind;
  const path: string[] = [];
  let at = declaration;
  while (at?.kind === k.BindingElement) {
    const element = at as Ast.BindingElement;
    const pattern = element.parent;
    if (pattern.kind === k.ObjectBindingPattern) {
      if (element.dotDotDotToken) return undefined;
      const name = nameOfProperty(mod, element.propertyName ?? element.name);
      if (name === undefined) return undefined;
      path.unshift(name);
    } else {
      if (element.dotDotDotToken) return undefined;
      path.unshift(String((pattern as Ast.ArrayBindingPattern).elements.findIndex((other) => same(other, element))));
    }
    at = pattern.parent;
  }
  if (!at || !path.length && at.kind !== k.VariableDeclaration) return undefined;
  if (at.kind === k.Parameter) {
    const fn = at.parent;
    if (!isFnNode(mod, fn) || (at as Ast.ParameterDeclaration).dotDotDotToken) return undefined;
    const index = fn.parameters.findIndex((parameter) => same(parameter, at));
    const base = elementOfParam(mod, fn, index, 0) ?? { fn, index, path: [] };
    return { param: { ...base, path: [...base.path, ...path] } };
  }
  if (at.kind !== k.VariableDeclaration) return undefined;
  const variable = at as Ast.VariableDeclaration;
  if (variable.parent?.parent?.kind === k.ForOfStatement) return { expression: (variable.parent.parent as Ast.ForOfStatement).expression, path: [ELEMENT, ...path] };
  if (!path.length || !variable.initializer || !isConstName(mod, variable.name)) return undefined;
  return { expression: variable.initializer, path };
}

