/**
 * Functions of the project handed by name to a package or a built-in (`todos.map(byText)`, `rowComponent={Row}`):
 * followed as if called there.
 */
import type { Entry } from '../analysis-results.ts';
import type { CallLike, FnNode, Input, SinkContext, Target, Value } from '../analysis-types.ts';
import { typeImport } from '../analyze-messages.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isCallLike, isFunctionLiteral, isWrapper, literalKey, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { declarationOf, signatureOf, symbolAt, typeAt } from '../checker-access.ts';
import { constraintOf, expectedAt, withoutNullish } from '../callbacks/expected-types.ts';
import { genericMember, listItemTypes, typeMentions, unionMembers } from '../packages/row-types.ts';
import { isExternalCallLike } from '../owners/callbacks-given.ts';
import { carriedAt, helperCalls } from '../owners/parameter-types.ts';
import { mayBeOtherModule } from './held-values.ts';
import { calleeFunction, functionFromExpression, isExternalCall, transparentlyWrapped } from './actions.ts';
import { mayBeProjectFunction } from '../callbacks/function-values.ts';
import { resolve, union } from '../resolution/traced-values.ts';
import { addSpread } from './returned-items.ts';
import { isLoose, selectExpected } from '../packages/selected-types.ts';
import { calleeText, isGenericData } from '../owners/record-slots.ts';
import { outOfSight } from '../writes/opaque-calls.ts';
import { compatible, writtenValue } from '../resolution/lost-reads.ts';
import { boxedTargets, heldTypenames, holdsFunctions } from '../resolution/loose-values.ts';
import { fixedDataParameters } from '../callbacks/parameter-paths.ts';
import { callbacksIn } from '../callbacks/bound-callbacks.ts';
import { selectPath, unseenFields, unseenNote } from '../packages/unnamed-fields.ts';
import { codeLine, foreignText } from '../places/storage.ts';
import { keyPosition } from '../packages/keyed-callbacks.ts';
import { anyStands } from '../packages/any-places.ts';
import { ELEMENT } from '../analyze-tables.ts';
import { looseEffectsOf, looselyTyped, narrows } from '../packages/loose-places.ts';
import { keptLoosely } from '../packages/unnamed-members.ts';
import { shortText } from '../provenance.ts';
import { sayLoose } from '../packages/loose-uses.ts';
import { castTypesOfParameter } from '../resolution/untraced-reasons.ts';
import { importedLiteral } from './picked-values.ts';
import { calleeTextOf } from '../packages/sinks.ts';
import { rowsOf } from '../packages/structured-data.ts';

/**
 * Function references inside lists and objects written in the arguments, below what
 * `callInputs` lists (`schedule([{ run: show }])`, `{ tasks: [show] }`).
 */
function nestedInputs(mod: ModuleAnalysis, inputs: readonly Input[]): Input[] {
  const k = mod.kind;
  const out: Input[] = [];
  const visit = (input: Input, node: Ast.Node, path: readonly string[]) => {
    const value = skipOuter(mod, node);
    if (path.length && (value.kind === k.Identifier || value.kind === k.PropertyAccessExpression)) {
      out.push({ index: input.index, name: input.name, expression: node, spread: false, nested: path });
      return;
    }
    if (path.length > 4) return;
    if (value.kind === k.ArrayLiteralExpression) {
      for (const element of (value as Ast.ArrayLiteralExpression).elements) {
        if (element.kind !== k.SpreadElement && element.kind !== k.OmittedExpression) visit(input, element, [...path, '*']);
      }
    } else if (value.kind === k.ObjectLiteralExpression) {
      for (const property of (value as Ast.ObjectLiteralExpression).properties) {
        const name = property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment
          ? nameOfProperty(mod, (property as Ast.PropertyAssignment).name) : undefined;
        if (name === undefined) continue;
        visit(input, property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name, [...path, name]);
      }
    }
  };
  for (const input of inputs) if (!input.spread) visit(input, input.expression, []);
  return out;
}

/**
 * The type the callee declares for a value inside a list or object written in its
 * arguments (see `nestedInputs`), before it is instantiated: `(item: T) => void` of
 * `tasks: { run: (item: T) => void }[]`, so a callee generic in the data is told apart.
 */
function nestedExpected(mod: ModuleAnalysis, node: CallLike, input: Input, path: readonly string[]): Sync.Type | undefined {
  const signature = signatureOf(mod, node);
  if (mod.checker.isUnknownSignature(signature)) return undefined;
  const declaration = signature.declaration?.resolve();
  let type: Sync.Type | undefined = declaration
    ? mod.facts.parameterType(mod.facts.declaredSignature(declaration), input.index)
    : undefined;
  if (type && input.name !== undefined) type = mod.facts.propertyType(withoutNullish(mod, type), input.name);
  for (const step of path) {
    if (!type) return undefined;
    const base = withoutNullish(mod, type);
    type = step === '*'
      ? (mod.facts.isList(base) ? listItemTypes(mod, base)[0] : undefined)
      : mod.facts.propertyType(base, step);
  }
  return type;
}

/**
 * A function with fragments passed by reference (`todos.map(renderTodo)`,
 * `renderItem={TodoRow}`) is called with data the callee chooses, so its fragments
 * are spread on the data passed alongside it. That is only sound when the callee
 * cannot make up the data (see `callbackOf`): it is declared outside the project, or
 * generic in it. Otherwise, or when nothing alongside carries the data (a
 * higher-order component, `withBorder(TodoItem)`), it is an error.
 */
export function spreadsByReference(mod: ModuleAnalysis, node: CallLike, inputs: readonly Input[], receiver: Ast.Node | undefined): void {
  const k = mod.kind;
  // Reducers of subscriptions are spread on events (see `spreadReducer`).
  if (node.kind === k.CallExpression && mod.operationsByCall.get(keyOf(node))) return;
  let external: boolean | undefined;
  // A generic helper of the project that calls the function with the data handed alongside is judged as a library is.
  const libraryLike = (input: Input) => (external ??= isExternalCallLike(mod, node)) || helperCalls(mod, node, input);
  for (const input of [...inputs, ...nestedInputs(mod, inputs)]) {
    const expression = skipOuter(mod, input.expression);
    if (input.spread) continue;
    // A list of functions a library made, written here or held in a const (`orderBy(todos, [property('text')])`): each one.
    const made = !input.nested && input.name === undefined && isCallLike(mod, node) ? madeInList(mod, expression) : [];
    if (made.length) {
      if (libraryLike(input)) for (const each of made) spreadPicked(mod, node, input, each, inputs, receiver);
      continue;
    }
    if (expression.kind !== k.Identifier && expression.kind !== k.PropertyAccessExpression) {
      // `todos.map(cells[key])`, `list.sort(flag ? byText : byId)`, `list.sort(byKey('text'))`: each function it may be.
      if (!input.nested && input.name === undefined && isCallLike(mod, node) && !isFunctionLiteral(mod, expression) &&
          libraryLike(input)) spreadPicked(mod, node, input, expression, inputs, receiver);
      continue;
    }
    if (carriedAt(mod, expression).length) continue;
    if (!input.nested && registryHandedOut(mod, node, input, expression)) continue;
    // (`todos.map(format.line)` of `const format = long ? Long : Short`, one of two modules: each function it may be.)
    const held = expression.kind === k.PropertyAccessExpression && input.name === undefined && !input.nested &&
      mayBeOtherModule(mod, (expression as Ast.PropertyAccessExpression).expression, (expression as Ast.PropertyAccessExpression).name.text);
    const fn = held ? undefined : functionFromExpression(mod, expression);
    const entry = fn && mod.host.entryFor(fn);
    if (!entry) {
      // `todos.map(helpers.byText)`: a function of the project the compiler does not follow to by name is each one it may be.
      // (And one a library call made, held in a const, `const done = matches({ done: true })`: as the call written here.)
      if (!input.nested && input.name === undefined && isCallLike(mod, node) &&
          (mayBeProjectFunction(mod, expression) || typedFunction(mod, expression) || madeByCall(mod, expression)) &&
          ((external ??= isExternalCallLike(mod, node)) || (!fn?.body && helperCalls(mod, node, input))) && rowsHandedAt(mod, node, input).size) {
        spreadPicked(mod, node, input, expression, inputs, receiver, true);
      } else if (fn && !(external ??= isExternalCallLike(mod, node))) {
        const others = inputs.filter((other) => other !== input && !other.spread && !isFunctionLiteral(mod, other.expression)).map((other) => other.expression);
        followThroughGeneric(mod, node, input, fn, undefined, expression, [receiver, ...others]);
      }
      continue;
    }
    // Wrapped by a higher-order component that renders it where its result is rendered.
    if (node.kind === k.CallExpression && same(transparentlyWrapped(mod, node as Ast.CallExpression), input.expression)) continue;
    const others = inputs.filter((other) => other !== input && !other.spread && !isFunctionLiteral(mod, other.expression)).map((other) => other.expression);
    external ??= isExternalCallLike(mod, node);
    if (external) {
      // Library callees: what they call it with is what they were given. A prop or a member by name too (see `spreadHandedByName`).
      if (!isCallLike(mod, node) || input.name !== undefined || input.nested) {
        spreadHandedByName(mod, node, input, fn, entry, expression, [receiver, ...others], inputs.filter((other) => other !== input));
        continue;
      }
      const targets = rowTargets(mod, union(mod, [receiver, ...others.filter((other) => !isFunctionLiteral(mod, other))]));
      for (const slot of entry.slots) if (!slot.path.length) addSpread(mod, targets, slot, entry, node, undefined);
      followHanded(mod, node, input, fn!, entry, targets, expression);
      continue;
    }
    const context: SinkContext = { node, fn: undefined, entry: undefined };
    const declared = input.nested ? nestedExpected(mod, node, input, input.nested) : expectedAt(mod, context, input.index, input.name, input.expression);
    const callable = declared && constraintOf(mod, withoutNullish(mod, declared));
    // Typed loosely (`<F>(fn: F) => F`, `unknown`): the callee cannot call it with typed data.
    if (!callable || isLoose(mod, callable)) continue;
    const signatures = mod.facts.callSignaturesOf(callable);
    const callee = calleeText(mod, node);
    const label = textOf(mod, expression);
    // A project function calls it with data of fixed types: that function's side spreads
    // what it reads where it calls it (see `bindCallbacks`).
    const target = calleeFunction(mod, node);
    for (const slot of entry.slots) {
      const fixed = signatures.some((signature) => {
        let expected: Sync.Type | undefined = mod.facts.parameterType(signature, slot.index);
        if (isGenericData(mod, expected)) return false;
        if (slot.path.length) expected = mod.facts.propertyType(withoutNullish(mod, expected), slot.path[0]!);
        return !expected || !isGenericData(mod, expected);
      });
      if (fixed && target) continue;
      const made = fixed && node.kind === k.NewExpression ? symbolAt(mod, (node as Ast.NewExpression).expression)?.declarations ?? [] : [];
      if (made.length && !outOfSight(mod, made)) {
        // A class of the project keeps what it is given, and its methods call it later.
        reportAt(mod, 'error', codes.callbackData, expression,
          `"new ${callee}()" keeps "${label}", and the compiler does not follow what the instance calls it with later, so it cannot tell ` +
          `which query to add the fields "${label}" reads to. Call "${label}" where the data is, or hand the data to the same call.`, { recipe: 'call-where-data' });
        return;
      }
      const sources = [receiver, ...others].filter((other): other is Ast.Node => !!other && carriedAt(mod, other).length > 0);
      // A function, not a component, handed on with nothing that carries its data (`bus.on('open', show)`): neither a generic
      // callee (nothing to pass on) nor rendering it fits; it is called where the data is.
      if (!sources.length && !/^[A-Z]/.test(label.split('.').pop()!)) {
        reportAt(mod, 'error', codes.callbackData, expression,
          `Nothing passed to "${callee}" alongside "${label}" carries the ${slot.on} data "${label}" is called with, and the code that ` +
          `calls it is out of sight, so the compiler cannot tell which query to add the fields "${label}" reads to. Call "${label}" ` +
          `where the data is: hand "${callee}" a function written here that finds the data in a query's (by an id it is given, say) ` +
          `and calls "${label}" with it.`, { recipe: 'call-where-data' });
        return;
      }
      if (fixed) {
        reportAt(mod, 'error', codes.callbackData, expression,
          `"${callee}" may call "${label}" with ${slot.on} data from anywhere, and its code is out of sight, so the compiler cannot tell ` +
          `which query to add the fields "${label}" reads to. Call a function of this project whose code the compiler can see, make ` +
          `"${callee}" generic in that data (<T>(items: T[], render: (item: T) => ...)) so it can only pass on data given to it here, ` +
          `or render "${label}" where the data is.`, { recipe: 'make-callee-generic' });
        return;
      }
      if (!sources.length) {
        reportAt(mod, 'error', codes.callbackData, expression,
          `Nothing passed to "${callee}" alongside "${label}" carries the ${slot.on} data it reads, so the compiler cannot tell ` +
          `which query to add its fields to. Render "${label}" where the data is passed to it (<${label} ${slot.path[0] ?? 'data'}={...} />) ` +
          'instead of wrapping it, or pass the data to the same call.', { recipe: 'render-wrapped' });
        return;
      }
      addSpread(mod, compatible(mod, rowsOf(mod, sources).targets, mod.schema.possibleTypes(slot.on)), slot, entry, node, undefined);
    }
    followThroughGeneric(mod, node, input, fn!, entry, expression, [receiver, ...others]);
  }
}

/**
 * A function of the project with fragments given by name to code out of sight as a prop or a member of an object
 * (react-select's `getOptionLabel={labelOf}`, `Option={TodoOption}` reading `props.data`): the package calls it with what
 * it was given beside it, as at a call's place (`todos.map(byName)`), where the package's type for it hands the data to
 * that parameter (or to its member, for a slot one member down). Was: passed over, and what it reads not fetched. When
 * nothing beside it carries the data, TACTIQL1018 at the name.
 */
function spreadHandedByName(mod: ModuleAnalysis, node: CallLike, input: Input, fn: FnNode | undefined, entry: Entry, expression: Ast.Node, others: readonly (Ast.Node | undefined)[],
  named: readonly Input[]): void {
  // Followed already by `libraryKeys`' walk: a `const` of a function literal, through its value, and a function inside an
  // object below a prop or member (`components={{ Option: TodoOption }}`, said there of another module's).
  if (!fn || isFunctionLiteral(mod, fn) || input.nested || input.name === undefined) return;
  const byName = handedByName(mod, node, input.index, input.name);
  if (!byName) return;
  const slots = entry.slots.flatMap((slot) => {
    const through = slot.path.length <= 1 ? byName.handed(slot.index, slot.path) : undefined;
    return through ? [{ slot, through }] : [];
  });
  if (!slots.length) return;
  const sources = others.filter((other): other is Ast.Node => !!other && (carriedAt(mod, other).length > 0 || heldTypenames(mod, typeAt(mod, other)).length > 0));
  const targets = sources.length ? rowTargets(mod, union(mod, sources)) : [];
  for (const { slot, through } of slots) {
    // A member the package's type does not name, that reaches the function through its own type parameter (react-window
    // 2's `rowComponent: (props: { index, style } & RowProps) => ...`): the data the code gives at that member of the prop
    // typed by the parameter (`rowProps={{ todos }}`, typed by a mapped type over it), not anything beside it.
    const rows = compatible(mod, through === true ? targets : handedThrough(mod, node, through, slot.path[0]!, named, byName.declared),
      mod.schema.possibleTypes(slot.on));
    if (!rows.length) {
      const callee = calleeText(mod, node);
      const label = textOf(mod, expression);
      reportAt(mod, 'error', codes.callbackData, expression,
        `"${callee}" may call "${label}" with ${slot.on} data from anywhere: nothing passed to it alongside carries that data, and its code ` +
        `is out of sight. Pass the data to the same ${isCallLike(mod, node) ? 'call' : 'element'}, or call "${label}" here with it.`,
        { recipe: 'call-where-data' });
      return;
    }
    addSpread(mod, rows, slot, entry, node, undefined);
  }
}

/**
 * For `spreadHandedByName` and `libraryKeys`: how code out of sight hands the data to a function given by name at a
 * prop or member (`name`, of the argument at `index`). `handed(index, path)` says it for the function's parameter at
 * `index` (or its member `path[0]`): `true` where the package's declared type for it names one of the package's own type
 * parameters, which it fills with what it is given beside it (`getOptionLabel: (option: Option) => string` of
 * `Select<Option>`); the type parameter itself where the member is not named but the parameter takes the type parameter
 * whole beside what it names (`(props: { index, style } & RowProps) => ...`); undefined where neither: a type the code
 * named (a context's `value: (todo: Todo) => unknown`), or a value the package only copies.
 */
function handedByName(mod: ModuleAnalysis, node: CallLike, index: number, name: string): {
  declared: Sync.Signature; handed: (index: number, path: readonly string[]) => true | Sync.Type | undefined;
} | undefined {
  const signature = signatureOf(mod, node);
  const declaration = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration?.resolve();
  if (!declaration) return undefined;
  const declared = mod.facts.declaredSignature(declaration);
  const own = declared.typeParameters ?? [];
  if (!own.length) return undefined;
  const { TypeFlags } = mod.host.backend.sync;
  const callables = unionMembers(mod, genericMember(mod, [mod.facts.parameterType(declared, index)], name)
    .map((type) => withoutNullish(mod, type))).flatMap((type) => mod.facts.callSignaturesOf(type));
  const handed = (at: number, path: readonly string[]): true | Sync.Type | undefined => {
    for (const callable of callables) {
      if (at >= callable.parameters.length) continue;
      const parameter = withoutNullish(mod, mod.facts.parameterType(callable, at));
      const type = path.length ? mod.facts.propertyType(parameter, path[0]!) : parameter;
      if (type && own.some((each) => typeMentions(mod, type, each, 0))) return true;
      if (type || !path.length) continue;
      const parts = parameter.flags & TypeFlags.Intersection ? (parameter as Sync.UnionOrIntersectionType).getTypes() : [parameter];
      const through = parts.find((part) => own.includes(part.id));
      if (through) return through;
    }
    return undefined;
  };
  return { declared, handed };
}

/**
 * For `libraryKeys`: whether a function declaration of the project with a body, given by name at a prop or a member of an
 * object argument (`rowComponent={TextRow}`), is followed where it is given (`spreadHandedByName`): the package's type
 * hands each of its reads of the data (its fragment's slots) the data given beside it, or, with no read of the data, its
 * first parameter takes what the package is given. Then what it reads is selected there, and nothing else is needed.
 */
export function followedByName(mod: ModuleAnalysis, node: CallLike, value: Ast.Node, fn: FnNode): boolean {
  const k = mod.kind;
  if (!fn.body || isExternalPath(fn.getSourceFile().fileName)) return false;
  const holder = value.parent?.kind === k.JsxExpression ? value.parent.parent : value.parent;
  let place: { index: number; name: string } | undefined;
  if (holder?.kind === k.JsxAttribute && !isCallLike(mod, node)) {
    const name = nameOfProperty(mod, (holder as Ast.JsxAttribute).name);
    if (name !== undefined) place = { index: 0, name };
  } else if ((holder?.kind === k.PropertyAssignment || holder?.kind === k.ShorthandPropertyAssignment) && holder.parent?.kind === k.ObjectLiteralExpression &&
    isCallLike(mod, node)) {
    const name = nameOfProperty(mod, (holder as Ast.PropertyAssignment).name);
    const index = (node.arguments ?? []).findIndex((argument) => same(skipOuter(mod, argument), holder.parent!));
    if (name !== undefined && index >= 0) place = { index, name };
  }
  if (!place) return false;
  const byName = handedByName(mod, node, place.index, place.name);
  if (!byName) return false;
  const slots = mod.host.entryFor(fn)?.slots ?? [];
  if (!slots.length) return byName.handed(0, []) !== undefined;
  return slots.every((slot) => slot.path.length <= 1 && byName.handed(slot.index, slot.path) !== undefined);
}

/**
 * For `spreadHandedByName`: the data given at member `member` of the prop or member beside it that the package types by
 * its type parameter `through` (`rowProps={{ todos }}` of `rowProps: ExcludeForbiddenKeys<RowProps>`, a mapped type over
 * it): where the value is an object the compiler reads, that member's; else what the whole value holds.
 */
function handedThrough(mod: ModuleAnalysis, node: CallLike, through: Sync.Type, member: string, named: readonly Input[], declared: Sync.Signature): readonly Target[] {
  const out: Target[] = [];
  for (const other of named) {
    if (other.name === undefined || other.spread || other.nested || isFunctionLiteral(mod, skipOuter(mod, other.expression))) continue;
    const typed = genericMember(mod, [mod.facts.parameterType(declared, other.index)], other.name).map((type) => withoutNullish(mod, type));
    if (!typed.some((type) => type.id === through.id || (type.isMappedType() && typeMentions(mod, type, through.id, 0)))) continue;
    const value = resolve(mod, other.expression);
    const written = value.members?.get(member);
    out.push(...rowTargets(mod, written ? union(mod, written) : value));
  }
  return out;
}

/**
 * A function of the project handed to a callee of the project generic in the data (`apply<T>(items: T[], fn: (item: T)
 * => string)`), which calls it with what is handed alongside: its parameters typed by what they read select that there,
 * as for a library call (see `followHanded`).
 */
function followThroughGeneric(mod: ModuleAnalysis, node: CallLike, input: Input, fn: FnNode, entry: Entry | undefined, expression: Ast.Node, others: readonly (Ast.Node | undefined)[]): void {
  if (input.nested || input.name !== undefined || !isCallLike(mod, node)) return;
  const sources = others.filter((other): other is Ast.Node => !!other && (carriedAt(mod, other).length > 0 || heldTypenames(mod, typeAt(mod, other)).length > 0));
  const resolved = signatureOf(mod, node);
  const own = mod.checker.isUnknownSignature(resolved) ? undefined : resolved.declaration?.resolve();
  const declaredAt = own && mod.facts.parameterType(mod.facts.declaredSignature(own), input.index);
  if (!sources.length || !declaredAt) return;
  const generic = (index: number) => unionMembers(mod, [withoutNullish(mod, declaredAt)]).some((member) =>
    mod.facts.callSignaturesOf(member).some((signature) => index < signature.parameters.length && isGenericData(mod, mod.facts.parameterType(signature, index))));
  followHanded(mod, node, input, fn, entry, rowTargets(mod, rowsOf(mod, sources)), expression, generic);
}

/**
 * For `spreadPicked`: a function whose own parameters are typed loose (`(value: any) => boolean` of lodash's
 * `matches({ done: true })`, `iteratee('text')`), at a position the call declares a function taking schema data
 * (`filter`'s `ListIterateeCustom<Todo, boolean>`): it is called with that data, as the declaration says.
 */
function looseCalledWithData(mod: ModuleAnalysis, node: CallLike, input: Input, type: Sync.Type): boolean {
  const own = mod.facts.callSignaturesOf(type);
  // (`(...args: any[]) => any`: a rest list of loose values is loose too.)
  const loose = (type: Sync.Type) => isLoose(mod, type) || (mod.facts.isList(type) && listItemTypes(mod, type).every((item) => isLoose(mod, item)));
  if (!own.length || !own.every((signature) => signature.parameters.every((_, index) => loose(mod.facts.parameterType(signature, index))))) return false;
  const signature = signatureOf(mod, node);
  if (mod.checker.isUnknownSignature(signature) || input.name !== undefined) return false;
  const declared = mod.facts.parameterType(signature, input.index);
  if (unionMembers(mod, [withoutNullish(mod, declared)]).some((member) => mod.facts.callSignaturesOf(member).some((callable) =>
    callable.parameters.some((_, index) => heldTypenames(mod, mod.facts.parameterType(callable, index)).length > 0)))) return true;
  // Resolved to an overload that takes any object there (lodash's `map(collection, iteratee?: object)`, which a function is):
  // another overload of the same function takes a function there that it calls with what the data is handed as.
  if (!isCallLike(mod, node)) return false;
  const args = (node as Ast.CallExpression).arguments ?? [];
  const data = args.findIndex((argument, index) => index !== input.index && argument.kind !== mod.kind.SpreadElement && carriedAt(mod, argument).length > 0);
  if (data < 0) return false;
  return mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, (node as Ast.CallExpression).expression))).some((sibling) => {
    if (input.index >= sibling.parameters.length || data >= sibling.parameters.length) return false;
    const handed = (sibling.typeParameters ?? []).filter((parameter) => typeMentions(mod, mod.facts.parameterType(sibling, data), parameter, 0));
    return handed.length > 0 && unionMembers(mod, [withoutNullish(mod, mod.facts.parameterType(sibling, input.index))]).some((member) =>
      mod.facts.callSignaturesOf(member).some((callable) => callable.parameters.some((_, index) =>
        handed.some((parameter) => typeMentions(mod, mod.facts.parameterType(callable, index), parameter, 0)))));
  });
}

/**
 * For `spreadsByReference`: a function handed to a library call that is no name, picked or made
 * where it is passed (`todos.map(cells[key])`, `list.sort(flag ? byText : byId)`, `list.sort(byKey('text'))`):
 * the fragments of each function it may be are spread on the data handed alongside, which is what the
 * library calls it with. One the compiler cannot follow is TACTIQL1055, with a function written there.
 */
function spreadPicked(mod: ModuleAnalysis, node: CallLike, input: Input, expression: Ast.Node, inputs: readonly Input[], receiver: Ast.Node | undefined, byName = false): void {
  if (carriedAt(mod, expression).length) return;
  const type = withoutNullish(mod, typeAt(mod, expression));
  if (!fixedDataParameters(mod, type).length && !looseCalledWithData(mod, node, input, type) && !rowsHandedAt(mod, node, input).size) return;
  const others = inputs.filter((other) => other !== input && !other.spread && !isFunctionLiteral(mod, skipOuter(mod, other.expression))).map((other) => other.expression);
  // (Rows that hold the data in members too, `todos.map((todo) => ({ todo }))`: see `selectHanded`.)
  const targets = rowTargets(mod, rowsOf(mod, [receiver, ...others].filter((other): other is Ast.Node => !!other &&
    (carriedAt(mod, other).length > 0 || heldTypenames(mod, typeAt(mod, other)).length > 0))));
  if (!targets.length) return;
  const found = callbacksIn(mod, expression);
  const fns = [...found.fns];
  const inPlace: FnNode[] = [];
  let unknown = found.unknown;
  for (const param of found.params) {
    const binders = mod.host.bindersOf(param.fn, param.index, param.path);
    // (Handed on by name, `todos.map(props.renderItem)`: a function written in place where the prop is given,
    // `renderItem={(todo) => ...}`, is followed there with what the component hands it, as for `todos.map((todo) =>
    // props.renderItem(todo))`; one given by its name, `renderItem={label}`, is followed here.)
    for (const fn of binders.fns) (byName && writtenInPlace(mod, fn) ? inPlace : fns).push(fn);
    unknown ??= binders.unknown ?? (binders.overflow ? expression : undefined);
  }
  // A function another call made, whose type names what it reads (`prop('text')`): those fields, and nothing to say.
  // One that names a field the data lacks is not followed so: TACTIQL1055 below.
  const written = skipOuter(mod, writtenValue(mod, expression));
  if (unknown && !fns.length && same(skipOuter(mod, unknown), written)) {
    const reads = madeReads(mod, written);
    const typenames = [...new Set(targets.flatMap((target) => mod.schema.possibleTypes(target.set.type)))];
    if (reads && reads.every((name) => typenames.some((typename) => !!mod.schema.field(typename, name)))) {
      for (const name of reads) selectPath(mod, targets, typenames, [name], expression, calleeText(mod, node));
      return;
    }
  }
  if (unknown) {
    const label = textOf(mod, expression);
    const local = unknown.getSourceFile().fileName === mod.file;
    const what = `"${local ? codeLine(mod, unknown) : foreignText(mod, unknown)}"${local ? '' : ` (${mod.host.position(unknown)})`}`;
    const made = skipOuter(mod, unknown).kind === mod.kind.CallExpression;
    const count = Math.max(1, mod.facts.callSignaturesOf(type)[0]?.parameters.length ?? 1);
    const names = count === 1 ? ['item'] : Array.from({ length: count }, (_, index) => String.fromCharCode(97 + index));
    const call = `(${names.join(', ')}) => cells[key](${names.join(', ')})`;
    // Made by a library from a path or a pattern (lodash's `matches({ done: true })`, `property('text')`): what it reads is
    // in what it was made with, so the function is written here instead, reading the fields by name.
    if (made && isExternalCall(mod, skipOuter(mod, unknown) as Ast.CallExpression)) {
      const fix = `(${names[0]}) => ${names[0]}.${unseenFields()[0]}`;
      reportAt(mod, 'error', codes.callbackUnbound, expression,
        `Cannot see which fields "${label}" reads: "${calleeText(mod, node)}" calls it with schema data, but ${what} is a function a library ` +
        'makes from the arguments it is given, and what it reads of the data is in those, which the compiler does not follow. ' +
        `Write the function here, reading the fields it needs by name: \`${fix}\`.${unseenNote(mod, fix)}`,
        { recipe: 'write-the-function' });
      return;
    }
    reportAt(mod, 'error', codes.callbackUnbound, expression,
      `Cannot see which functions "${label}" may be: "${calleeText(mod, node)}" calls it with schema data, and what those functions read has to be ` +
      `added to the query, but ${what} ${made ? 'is a function that call returns, which the compiler does not follow to every function it may return' : 'may be any function'}. ` +
      `Pass a function written here that calls each function by its name, or picks it from an object or list of the project written out: \`${call}\`.`,
      { recipe: 'call-function-list' });
    return;
  }
  if (inPlace.length && looseBetween(mod, node, input, expression, inPlace)) return;
  for (const fn of fns) {
    const entry = mod.host.entryFor(fn);
    for (const slot of entry?.slots ?? []) {
      if (!slot.path.length) addSpread(mod, compatible(mod, targets, mod.schema.possibleTypes(slot.on)), slot, entry!, node, undefined);
    }
    followHanded(mod, node, input, fn, entry, targets, expression);
  }
}

/** Whether a value is typed `Function`, which names no parameter (`items.map(f as any)` of `f: Function`). */
function typedFunction(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const symbol = withoutNullish(mod, typeAt(mod, expression)).getSymbol();
  return symbol?.name === 'Function' && symbol.declarations.some((declaration) => isExternalPath(declaration.path));
}

/**
 * For `spreadPicked`: a function that came as a parameter and is handed on by name (`items.map(render)`), typed so that the
 * data gets `any` on its way through (`render: (item: any) => unknown`, `render: any`, `render as (item: any) => unknown`).
 * A function written where it is given (`own(todos, (item) => item.done)`) takes its parameter's type from there, so what
 * it reads is lost: TACTIQL1160 at the type to write, where one of those functions (`fns`) has a parameter for the data.
 */
function looseBetween(mod: ModuleAnalysis, node: CallLike, input: Input, expression: Ast.Node, fns: readonly FnNode[]): boolean {
  for (const [index, handed] of rowsHandedAt(mod, node, input)) {
    const read = fns.some((fn) => fn.parameters.some((parameter, at) => at === index || (!!parameter.dotDotDotToken && at < index)));
    if (!read) continue;
    // (A cast where it is handed on, `f as (item: any) => unknown`, and the type it was declared with.)
    for (const at of [expression, input.expression]) {
      const type = withoutNullish(mod, typeAt(mod, at));
      const own = mod.facts.callSignaturesOf(type)[0];
      const taken = own && mod.facts.parameterType(own, index);
      if (own ? !taken || !anyStands(mod, taken, handed) : !isLoose(mod, type) && !typedFunction(mod, at)) continue;
      const data = mod.checker.typeToString(handed);
      const name = shortText(mod, expression);
      reportAt(mod, 'error', codes.typedAny, input.expression,
        `"${name}" is called by "${calleeText(mod, node)}" with schema data (${data}), and is typed ${mod.checker.typeToString(type)} here, so the fields ` +
        'the function given for it reads cannot be followed back to the query and are not fetched. ' +
        (at !== expression ? `Hand "${name}" on without the cast` : own ? `Type its parameter as ${data}` : `Type "${name}" as a function that takes ${data}`) +
        `${importNote(mod, data, mod.file)}.`, { recipe: 'type-parameter' });
      return true;
    }
  }
  return false;
}

/** Whether a name holds what a library call returns (`const done = matches({ done: true })`, of this module), a cast of it too. */
function madeByCall(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const value = skipOuter(mod, writtenValue(mod, expression));
  return value !== skipOuter(mod, expression) && value.kind === mod.kind.CallExpression && isExternalCall(mod, value as Ast.CallExpression);
}

/** The functions library calls made in a list written here or held in a const of this module (`[property('text')]`). */
function madeInList(mod: ModuleAnalysis, expression: Ast.Node): readonly Ast.Node[] {
  const list = skipOuter(mod, writtenValue(mod, expression));
  if (list.kind !== mod.kind.ArrayLiteralExpression) return [];
  return (list as Ast.ArrayLiteralExpression).elements.map((element) => skipOuter(mod, element))
    .filter((element) => element.kind === mod.kind.CallExpression && isExternalCall(mod, element as Ast.CallExpression));
}

/** For `spreadPicked`: a function expression written where it is given (an argument, a prop, a property), not one held by a name. */
function writtenInPlace(mod: ModuleAnalysis, fn: FnNode): boolean {
  const k = mod.kind;
  if (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression) return false;
  let at: Ast.Node = fn;
  while (at.parent && isWrapper(mod, at.parent)) at = at.parent;
  return at.parent?.kind !== k.VariableDeclaration;
}

/**
 * For `spreadPicked`: the fields a function another call made says by its type that it reads of what it is called
 * with. Generic in its own parameter, constrained to an object of them (ramda's `prop('text')`, typed
 * `<U extends { text?: unknown }>(obj: U) => U['text']`); or its parameter is a type parameter of the call that made it,
 * and that call names a key of it (remeda's `prop<T, Key extends KeysOfUnion<T>>(key: Key): (data: T) => ...`).
 * Undefined when its type says nothing of what it reads.
 */
function madeReads(mod: ModuleAnalysis, expression: Ast.Node): readonly string[] | undefined {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  const made = skipOuter(mod, expression);
  if (made.kind !== k.CallExpression || !isExternalCall(mod, made as Ast.CallExpression)) return undefined;
  const call = made as Ast.CallExpression;
  const signatures = mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, call)));
  if (signatures.length !== 1 || !signatures[0]!.parameters.length) return undefined;
  const parameter = mod.facts.parameterType(signatures[0]!, 0);
  if (parameter.isTypeParameter()) {
    const constraint = parameter.getConstraint();
    if (!constraint || !(constraint.flags & TypeFlags.Object) || mod.checker.getIndexInfosOfType(constraint).length) return undefined;
    const names = mod.checker.getPropertiesOfType(constraint).map((property) => property.name);
    return names.length ? names : undefined;
  }
  const maker = signatureOf(mod, call);
  if (mod.checker.isUnknownSignature(maker) || !maker.declaration || !isExternalPath(maker.declaration.path)) return undefined;
  const resolved = maker.declaration.resolve();
  if (!resolved) return undefined;
  const declared = mod.facts.declaredSignature(resolved);
  const result = mod.facts.callSignaturesOf(withoutNullish(mod, mod.checker.getReturnTypeOfSignature(declared)));
  const tied = new Set((declared.typeParameters ?? []).filter((own) =>
    result.some((each) => each.parameters.length > 0 && typeMentions(mod, mod.facts.parameterType(each, 0), own, 0))));
  if (!tied.size) return undefined;
  const names: string[] = [];
  call.arguments.forEach((argument, index) => {
    const key = index < declared.parameters.length ? literalKey(mod, skipOuter(mod, argument)) : undefined;
    if (key !== undefined && keyPosition(mod, mod.facts.parameterType(declared, index), tied, 0)) names.push(key);
  });
  return names.length ? names : undefined;
}

/**
 * The parameters at which a library call calls the function handed as `input` with schema data, as its declaration
 * says once resolved here, and the type of each: `todos.map(f)` calls `f(todo, index, todos)`, so 0 and 2; `todos.reduce(f, '')` 1 and 3.
 */
function rowsHandedAt(mod: ModuleAnalysis, node: CallLike, input: Input): ReadonlyMap<number, Sync.Type> {
  const out = new Map<number, Sync.Type>();
  if (input.name !== undefined || input.nested || !isCallLike(mod, node)) return out;
  const signature = signatureOf(mod, node);
  if (mod.checker.isUnknownSignature(signature)) return out;
  const declared = withoutNullish(mod, mod.facts.parameterType(signature, input.index));
  for (const member of unionMembers(mod, [declared])) {
    for (const callable of mod.facts.callSignaturesOf(member)) {
      callable.parameters.forEach((_, index) => {
        const type = mod.facts.parameterType(callable, index);
        if (!out.has(index) && heldTypenames(mod, type).length) out.set(index, type);
      });
    }
  }
  return new Map([...out].sort(([a], [b]) => a - b));
}

/**
 * A function of the project handed where a library call calls it with schema data (`todos.map(byText)`,
 * `todos.toSorted(compare)`, `Array.from(todos, label)`) is followed as if called there with that data,
 * `todos.map((todo) => byText(todo))`: a parameter of a schema type gets a fragment (its slot, spread by the caller),
 * one typed by what it reads (`{ text: string }`, `Pick<Todo, 'text'>`, `<T extends { text: string }>`) selects
 * that, one typed unknown what it is cast to inside (else it is data handed whole: TACTIQL1096 when nothing reads it),
 * and one typed any, or with any below it (`readonly any[]` handed a list), is TACTIQL1160. `only` keeps the parameters a callee of the project calls with the data alongside.
 */
export function followHanded(mod: ModuleAnalysis, node: CallLike, input: Input, fn: FnNode, entry: Entry | undefined, targets: readonly Target[], expression: Ast.Node,
  only?: (index: number) => boolean): void {
  if (!targets.length || !fn.parameters) return;
  const { TypeFlags } = mod.host.backend.sync;
  const signature = signatureOf(mod, node);
  if (mod.checker.isUnknownSignature(signature)) return;
  const declared = withoutNullish(mod, mod.facts.parameterType(signature, input.index));
  for (const index of rowsHandedAt(mod, node, input).keys()) {
    const parameter = fn.parameters[index];
    if (!parameter || parameter.dotDotDotToken || (only && !only(index))) continue;
    const handed = unionMembers(mod, [declared]).flatMap((member) => mod.facts.callSignaturesOf(member))
      .map((callable) => mod.facts.parameterType(callable, index));
    // Rows that hold the data in members (`todos.map((todo) => ({ todo })).map(fn)`, a tuple): see `selectHanded`.
    const holder = handed.length === 1 && holdsInMembers(mod, handed[0]!);
    if (entry?.slots.some((slot) => slot.index === index && (!holder || !slot.path.length))) continue;
    const typenames = [...new Set(handed.flatMap((type) => heldTypenames(mod, type)))];
    const rows = compatible(mod, targets, typenames);
    if (!rows.length) continue;
    const own = constraintOf(mod, typeAt(mod, parameter));
    // Typed any, or with any below it where the data goes (`readonly any[]` given a list, `{ items: any[] }` given an
    // object holding it): as a call written out is (`anyStands`, the same test for both, given what the call hands it,
    // so a member typed any that holds no data, `{ todo: Todo; extra?: any }`, says nothing).
    if (anyStands(mod, own, handed[0])) {
      if (fn.body) anyHanded(mod, node, parameter, expression, handed[0]!, own);
      continue;
    }
    // (And a list whose items the parameter types unknown, cast inside: `(items[0] as { text: string })`.)
    if (holder || (handed.length === 1 && looseAt(mod, handed[0]!, own, 0))) {
      selectHanded(mod, node, rows, handed[0]!, own, fn, entry, index, [], expression, 0);
      continue;
    }
    if (mod.facts.direct(withoutNullish(mod, own)).length) continue;
    // Typed loosely (`unknown`, `object`, `{}`), each row followed into the body as `followLoose` does for a call. (Not
    // a type parameter constrained so, `T extends object`: the walk of generic helpers follows that one.)
    if (!holder && handed.length === 1 && looselyTyped(mod, own) && !withoutNullish(mod, typeAt(mod, parameter)).isTypeParameter() && fn.body && !narrows(mod, fn) && !isExternalPath(fn.getSourceFile().fileName)) {
      const items = mod.facts.isList(withoutNullish(mod, handed[0]!));
      const effects = parameter.name.kind === mod.kind.Identifier ? looseEffectsOf(mod, fn, index, [], items, 0) : undefined;
      const caller = shortText(mod, isCallLike(mod, node) ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
      const named = parameter.name.kind === mod.kind.Identifier ? shortText(mod, parameter.name) : `#${index + 1}`;
      const literal = isFunctionLiteral(mod, skipOuter(mod, input.expression));
      const name = literal ? 'the function' : `"${shortText(mod, input.expression)}"`;
      if (effects && sayLoose(mod, effects, { expression, typenames, targets: rows, name, typeText: mod.checker.typeToString(own), list: items, fn,
        lead: `"${caller}" calls ${literal ? 'the function it is given' : name} with ${typenames.join(' | ')} data at its parameter "${named}", typed ${mod.checker.typeToString(own)}` })) continue;
    }
    if (isLoose(mod, own)) {
      const casts = castTypesOfParameter(mod, fn, index);
      for (const cast of casts) selectHandedTo(mod, fn, rows, cast, expression);
      if (casts.length) continue;
      if (own.flags & TypeFlags.Unknown) mod.serialized.push({ expression, targets: rows });
      continue;
    }
    selectHandedTo(mod, fn, rows, own, expression);
  }
}

/** What the type of a function's parameter names, and what the function does with it past that type (see `widenedTypes`). */
function selectHandedTo(mod: ModuleAnalysis, fn: FnNode, rows: readonly Target[], type: Sync.Type, expression: Ast.Node): void {
  const { handingTo } = mod;
  mod.handingTo = [fn];
  selectExpected(mod, rows, type, expression, undefined, 0);
  mod.handingTo = handingTo;
}

/**
 * For `followHanded`: the objects handed as rows, the data's own or, for rows that hold it in members
 * (`todos.map((todo) => ({ todo }))`), the objects those members hold.
 */
export function rowTargets(mod: ModuleAnalysis, value: Value): readonly Target[] {
  return value.targets.length ? value.targets : boxedTargets(mod, value, 0);
}

/** The item type of a list that is not a tuple (`Todo[]`, `readonly unknown[]`), else undefined. */
export function listItem(mod: ModuleAnalysis, type: Sync.Type): Sync.Type | undefined {
  const list = withoutNullish(mod, type);
  if (!mod.facts.isList(list) || mod.checker.isTupleType(list)) return undefined;
  // An intersection with a function (`$Field<readonly Comment[], ...>`) is no type reference: its list member's item.
  const items = listItemTypes(mod, list);
  return items.length === 1 ? items[0] : undefined;
}

/**
 * Whether a parameter typed `own`, handed `given`, types loose (`unknown`, `object`) a place where the data sits below
 * the top: a member, a tuple's element, a list's item (`{ todo: unknown }`, `readonly [unknown, number]`, `unknown[]`).
 */
export function looseAt(mod: ModuleAnalysis, given: Sync.Type, own: Sync.Type, depth: number): boolean {
  const row = withoutNullish(mod, given);
  const mine = withoutNullish(mod, own);
  if (depth > 4 || !heldTypenames(mod, row).length && !mod.facts.direct(row).length) return false;
  if (mod.facts.direct(row).length) return depth > 0 && isLoose(mod, mine) && !(mine.flags & mod.host.backend.sync.TypeFlags.Any);
  const item = listItem(mod, row);
  if (item) {
    const own_item = listItem(mod, mine);
    return !!own_item && looseAt(mod, item, own_item, depth + 1);
  }
  if (!holdsInMembers(mod, row)) return false;
  return mod.checker.getPropertiesOfType(row).some((property) => {
    const at = mod.facts.propertyType(row, property.name);
    const typed = mod.facts.propertyType(mine, property.name);
    return !!at && !!typed && looseAt(mod, at, typed, depth + 1);
  });
}

/** For `followHanded`: a row that is no schema object or list but holds one in its members (an object, a tuple). */
export function holdsInMembers(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const row = withoutNullish(mod, type);
  if (mod.facts.direct(row).length || !(row.flags & mod.host.backend.sync.TypeFlags.Object)) return false;
  if (mod.facts.isList(row) && !mod.checker.isTupleType(row)) return false;
  return heldTypenames(mod, row).length > 0;
}

/**
 * For `followHanded`: what a parameter typed `own` reads of rows that hold the data in members, walked down the row's
 * type and the parameter's together to where the data sits (`[{ todo }].map(fn)` with `fn(box: { todo: { text: string }
 * })` reads text; `{ todo: Todo }` is its fragment there; `{ todo: unknown }` cast inside reads what the cast names).
 */
export function selectHanded(mod: ModuleAnalysis, node: CallLike, rows: readonly Target[], handed: Sync.Type, own: Sync.Type, fn: FnNode, entry: Entry | undefined,
  index: number, path: readonly string[], expression: Ast.Node, depth: number): void {
  const { TypeFlags } = mod.host.backend.sync;
  const row = withoutNullish(mod, handed);
  const mine = withoutNullish(mod, own);
  const item = listItem(mod, row);
  const own_item = item && listItem(mod, mine);
  if (depth < 4 && item && own_item && looseAt(mod, item, own_item, depth + 1)) {
    selectHanded(mod, node, rows, item, own_item, fn, entry, index, [...path, '[]'], expression, depth + 1);
    return;
  }
  if (depth < 4 && holdsInMembers(mod, row)) {
    const properties = mod.checker.getPropertiesOfType(row);
    mod.facts.prefetchPropertyTypes(properties, row, mine);
    for (const property of properties) {
      const at = mod.facts.propertyType(row, property.name);
      const typed = mod.facts.propertyType(mine, property.name);
      if (!at || !typed || !heldTypenames(mod, at).length) continue;
      selectHanded(mod, node, rows, at, typed, fn, entry, index, [...path, property.name], expression, depth + 1);
    }
    return;
  }
  const here = compatible(mod, rows, heldTypenames(mod, row));
  if (!here.length) return;
  if (mod.facts.direct(mine).length) {
    // Typed by the schema type where the data sits: the parameter's fragment there.
    for (const slot of entry?.slots ?? []) {
      const named = path.filter((name) => name !== '[]');
      if (slot.index === index && slot.path.length === named.length && slot.path.every((name, at) => name === named[at])) {
        addSpread(mod, compatible(mod, here, mod.schema.possibleTypes(slot.on)), slot, entry!, node, undefined);
      }
    }
    return;
  }
  if (isLoose(mod, mine)) {
    const casts = castTypesOfParameter(mod, fn, index, path);
    for (const cast of casts) selectHandedTo(mod, fn, here, cast, expression);
    // (Followed into this function; where it hands on what holds the data, see `keptLoosely`.)
    if (casts.length) {
      mod.followedLoosely.add(expression);
      const down = path.map((step) => (step === '[]' ? ELEMENT : step));
      const effects = fn.body && looseEffectsOf(mod, fn, index, down, false, 0);
      if (effects) keptLoosely(mod, expression, here.map((target) => target.set.type), fn, index, down, effects);
    }
    if (!casts.length && mine.flags & TypeFlags.Unknown) mod.serialized.push({ expression, targets: here });
    return;
  }
  selectHandedTo(mod, fn, here, own, expression);
}

/** ` (import type { Issue } from '../graphql')`: how the module of `file` names the generated types of `type`; empty when it names none. */
export function importNote(mod: ModuleAnalysis, type: string, file: string): string {
  const line = typeImport(type, file, mod.host.generatedFile, (name) => !!mod.schema.schema.getType(name) && !name.startsWith('__') && !['String', 'Int', 'Float', 'Boolean', 'ID'].includes(name));
  return line ? ` (${line})` : '';
}

/** For `followHanded`: TACTIQL1160 for a parameter typed any, or with any below it, of a function a call calls with schema data. */
function anyHanded(mod: ModuleAnalysis, node: CallLike, parameter: Ast.ParameterDeclaration, expression: Ast.Node, handed: Sync.Type, own: Sync.Type): void {
  const type = mod.checker.typeToString(handed);
  const name = foreignText(mod, parameter.name);
  const callee = calleeText(mod, node);
  const typed = own.flags & mod.host.backend.sync.TypeFlags.Any ? 'which is typed any' :
    `which is typed ${mod.checker.typeToString(own)}, where any stands for it or for data inside it`;
  const message = `"${shortText(mod, expression)}" is called by "${callee}" with schema data (${type}) as "${name}", ${typed}, so the ` +
    `fields it reads from it cannot be followed back to the query and are not fetched. Type "${name}" as ${type}${importNote(mod, type, parameter.getSourceFile().fileName)}.`;
  const annotation = parameter.type;
  if (!annotation) {
    reportAt(mod, 'error', codes.typedAny, expression, message, { recipe: 'type-parameter' });
    return;
  }
  if (annotation.getSourceFile().fileName === mod.file) {
    reportAt(mod, 'error', codes.typedAny, annotation, message, { recipe: 'type-parameter' });
    return;
  }
  const source = annotation.getSourceFile();
  reportAt(mod, 'error', codes.typedAny, expression, message, {
    recipe: 'type-parameter',
    related: [mod.host.locate(source.fileName, annotation.getStart(source), annotation.end, `"${name}" typed any, which to type as ${type}`)],
  });
}

/**
 * A list or object of functions of another module (see `importedRegistry`) whose functions take schema data, handed
 * to code out of sight (`renderTable(todos, columns)`): what they read where that code calls them is not followed from
 * here, generic in the data or not. Reported as `sink` reports it, once; true when it is.
 */
function registryHandedOut(mod: ModuleAnalysis, node: CallLike, input: Input, expression: Ast.Node): boolean {
  if (expression.kind !== mod.kind.Identifier || !isCallLike(mod, node) || (!isExternalCallLike(mod, node) && calleeFunction(mod, node))) return false;
  // (Handed to code out of sight, another module's list counts as changed (see \`listWriter\`): its literal is what matters here.)
  const declaration = declarationOf(mod, expression);
  if (!declaration || !importedLiteral(mod, declaration)) return false;
  // Only where the callee is declared to take functions (`columns: { cell: (row: T) => unknown }[]`): `Object.values(cells)` calls none.
  const signature = signatureOf(mod, node);
  const calleeDeclaration = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration?.resolve();
  const declared = calleeDeclaration && mod.facts.parameterType(mod.facts.declaredSignature(calleeDeclaration), input.index);
  if (!declared || !holdsFunctions(mod, input.name !== undefined ? mod.facts.propertyType(withoutNullish(mod, declared), input.name) : declared, 0)) return false;
  const type = withoutNullish(mod, typeAt(mod, expression));
  const items = mod.facts.isList(type) ? listItemTypes(mod, type).slice(0, 1) : [type];
  const takesData = items.some((item) => {
    const members = [...mod.checker.getTypeOfSymbol(mod.checker.getPropertiesOfType(item)), ...mod.checker.getIndexInfosOfType(item).map((info) => info.valueType)];
    return members.some((member) => fixedDataParameters(mod, member).length > 0);
  });
  if (!takesData) return false;
  const start = expression.getStart(mod.sourceFile);
  if (!mod.diagnostics.some((diagnostic) => diagnostic.code === codes.callbackUnbound && diagnostic.start === start)) {
    const callee = calleeTextOf(mod, expression);
    reportAt(mod, 'error', codes.callbackUnbound, expression,
      `"${textOf(mod, expression)}" is a list of another module handed to "${callee}": what the functions in its items read where ` +
      `"${callee}" calls them with schema data is not followed from here. Call the functions of its items here, where the data is ` +
      `(${textOf(mod, expression)}.map((item) => ...)), or write the list in this module.`, { recipe: 'call-items-here' });
  }
  return true;
}

