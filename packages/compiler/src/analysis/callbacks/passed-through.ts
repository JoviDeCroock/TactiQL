/**
 * Data handed on whole: a component that spreads its props or hands an argument on unread (`spreadPassThrough`), a
 * copy that also holds other data, and data given back to the package it came from.
 */
import type { Entry, Slot } from '../analysis-results.ts';
import { ANY_FIELD } from '../analysis-types.ts';
import type { CallLike, FnNode, Input, ParamPath, SinkContext, Target, Value } from '../analysis-types.ts';
import { readableWithout } from '../analyze-functions.ts';
import { ASSERTION_PACKAGES, EMPTY, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { ownPackageOf } from '../../shared/own-packages.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isCallLike, isFnNode, isFunctionLiteral, isWrapper, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, primitiveOnly, signatureOf, typeAt } from '../checker-access.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { resolve } from '../resolution/traced-values.ts';
import { isMockValue, madeHere, signalHeld } from '../resolution/written-objects.ts';
import { untraceable } from '../resolution/untraced-reasons.ts';
import { alternatives } from '../resolution/spread-members.ts';
import { addSpread, objectProperties, packageCode, tagComponent } from '../spreads/returned-items.ts';
import { copyOf, typeHolds } from '../returns/summaries.ts';
import { shortText } from '../provenance.ts';
import { givenToState } from '../bindings/reducers.ts';
import { constraintOf, expectedAt, withoutNullish } from './expected-types.ts';
import { libraryReadsAnything } from '../packages/unnamed-fields.ts';
import { libraryKeys } from './library-keys.ts';
import { isLoose } from '../packages/selected-types.ts';
import { isConstName } from '../bindings/assignments.ts';
import { listItemTypes, madeColumns } from '../packages/row-types.ts';
import { anyParameter } from '../positions/erased-types.ts';
import { plainPropLiteral } from './called-values.ts';
import { slotTarget } from '../owners/owner-guards.ts';
import { projectedFrom } from '../contexts/context-shapes.ts';
import { memberOf } from '../resolution/member-types.ts';
import { sinkValue } from '../packages/sinks.ts';
import { unseenAt } from './unseen-code.ts';
import { functionName } from '../module-syntax.ts';

/**
 * Whether what a copy of schema data writes as a field may be other data than that field of the data copied: not for a copy
 * of the field itself (`{ ...todo, author: { ...todo.author, name } }`), which holds what is read of it.
 */
function holdsOther(value: Value, copied: Target, name: string): boolean {
  if (value.why || value.param) return true;
  const own = [...copied.set.fields.values()].filter((field) => field.name === name).map((field) => field.set);
  return value.targets.some((target) => target.written || !own.includes(target.set));
}

/** For `callbacksPassed`: a value typed any, or what a callee typed any returns. */
export function typedAnyValue(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const value = skipOuter(mod, node);
  const callee = value.kind === mod.kind.CallExpression ? skipOuter(mod, (value as Ast.CallExpression).expression) : undefined;
  return !!(typeAt(mod, callee ?? value).flags & TypeFlags.Any);
}

/** Spreads a slot's fragment on the data an expression passes for it. */
export function spreadOn(mod: ModuleAnalysis, expression: Ast.Node, slot: Slot, entry: Entry, call: CallLike | undefined): void {
  if (!carriedAt(mod, expression).length) return; // null, undefined, ...
  let value = resolve(mod, expression);
  if (value.targets.length && copyAlsoHolds(mod, expression, value, entry, call)) return;
  // A feed (what `startPages()` returned, or a hook returned of it) handed to a prop typed as one: what the
  // component reads of its pages is read from each page (`insert: { into: feed }` reads nothing).
  if (!value.targets.length && value.lazy?.has('pages')) {
    const pages = value.lazy.get('pages')!();
    if (pages.targets.length) value = pages;
  }
  if (!value.targets.length) {
    // Made here, not fetched (a fixture, column definitions, a fixture in a signal): nothing to select.
    if ((!value.why || signalHeld(mod, expression)) && madeHere(mod, expression)) {
      const start = expression.getStart(mod.sourceFile);
      if (!mod.fixtures.some((site) => site.start === start && site.fragment === slot.fragment)) {
        mod.fixtures.push({ start, end: expression.end, fragment: slot.fragment, file: entry.file, on: slot.on, callee: entry.name, mock: isMockValue(mod, expression) });
      }
      return;
    }
    untraceable(mod, expression, value.why);
    return;
  }
  addSpread(mod, value.targets, slot, entry, expression, call);
}

/**
 * For `spreadOn`: a copy that also holds other schema data under a field of the data copied (`{ ...todo, author: other }`,
 * or two different data spread): what is read of that field is not read of the data copied, where the fragment is
 * spread. TACTIQL1007 at the copy, as `dataCopyFor` says of one written in a call; true when said.
 */
function copyAlsoHolds(mod: ModuleAnalysis, expression: Ast.Node, value: Value, entry: Entry, call: CallLike | undefined): boolean {
  const typenames = copyOf(mod, typeAt(mod, expression));
  const held = new Map<string, string>();
  for (const [name, nodes] of typenames.length ? value.members ?? [] : []) {
    if (!typenames.some((typename) => !!mod.schema.field(typename, name))) continue;
    const other = nodes.find((node) => {
      const written = resolve(mod, node);
      return (carriedAt(mod, node).length > 0 || written.targets.length > 0) && !(written.targets.length && value.targets.every((target) => !holdsOther(written, target, name)));
    });
    if (other) held.set(name, `${name}: ${shortText(mod, other)}`);
  }
  for (const other of held.values()) return sayAlsoHolds(mod, expression, other, typenames.length ? typenames : [...new Set(value.targets.map((target) => target.set.type))], entry, call);
  // (One taken out of a list, a Map or a pattern the copy was put into: see `addSpread`.)
  return false;
}

/**
 * As `copyAlsoHolds`, of the data itself wherever a fragment is spread on it (a callback handed over by name, a member
 * a spread of props holds, what a tagged template is given): a field written anew (`Target.written`) with other data.
 */
export function writtenElsewhere(mod: ModuleAnalysis, targets: readonly Target[], site: Ast.Node, entry: { name: string }, call: CallLike | undefined): boolean {
  for (const target of targets) {
    for (const [name, gets] of target.written ?? []) {
      // (A name the code added is none a function that takes the data itself reads.)
      if (name !== ANY_FIELD && !mod.schema.possibleTypes(target.set.type).some((typename) => !!mod.schema.field(typename, name))) continue;
      if (gets.some((get) => holdsOther(get(), target, name))) return sayAlsoHolds(mod, site, name === ANY_FIELD ? 'a field' : name, [target.set.type], entry, call);
    }
  }
  return false;
}

function sayAlsoHolds(mod: ModuleAnalysis, expression: Ast.Node, other: string, copied: readonly string[], entry: { name: string }, call: CallLike | undefined): true {
  const callee = call ? (isCallLike(mod, call) ? textOf(mod, call.expression) : `<${textOf(mod, call.tagName)}>`) : `"${entry.name}"`;
  const start = expression.getStart(mod.sourceFile);
  // (Each slot and each component a tag may be spreads a fragment of its own at one place.)
  if (mod.saidAlsoHolds.has(start)) return true;
  mod.saidAlsoHolds.add(start);
  reportAt(mod, 'error', codes.slotNotTraceable, expression,
    `"${shortText(mod, expression)}" is a copy of ${copied.join(' | ')} data that also holds "${other}", other schema data: ` +
      `what ${callee} reads of the copy is selected on the data copied, so a field it reads of "${other.replace(/:.*$/, '')}" would be missing. ` +
      `Pass the data itself, and what you write over it as a ${call && !isCallLike(mod, call) ? 'prop' : 'parameter'} of its own.`,
    { recipe: 'pass-data-itself' });
  return true;
}

/** Whether an expression that is not schema data may be an object holding some. */
export function mayHoldSchema(mod: ModuleAnalysis, expression: Ast.Node): boolean {
  const node = skipOuter(mod, expression);
  if (node.kind === mod.kind.ObjectLiteralExpression) return !plainPropLiteral(mod, node);
  // Any other expression may evaluate to such an object: a variable, a property, what a
  // helper returns (`box(todo)`, `await box(todo)`), either branch of a conditional.
  if (isFunctionLiteral(mod, node) || primitiveOnly(mod, node)) return false;
  return typeHolds(mod, typeAt(mod, node));
}

/**
 * An object handed over as a whole whose properties the callee reads: spread
 * syntax (`<Item {...props} />`, `f({ ...view })`), or `f(view)` where `f` takes
 * the object apart. Each property the callee has a slot for gets its fragment
 * spread on what is passed for it; others go through `sink`. `under`: the prop the object is passed as, for slots one
 * member down (`<Row todo={todo} />` of `{ todo }: { todo: Pick<Todo, 'text' | 'author'> }`, see `projectedSlots`).
 */
export function spreadPassThrough(mod: ModuleAnalysis, input: Input, overridden: ReadonlySet<string | undefined>, context: SinkContext, under?: string): void {
  const { node, entry } = context;
  // `setForm({ ...form, text })`: a copy put into the state reads none of its fields (see `givenToState`).
  if (givenToState(mod, node)) return;
  // Resolved only for a property that is passed on: one written after the spread is not read from it.
  let resolved: Value | undefined;
  const valueOf = () => resolved ??= resolve(mod, input.expression);
  let handedBack: boolean | undefined;
  const given = withoutNullish(mod, typeAt(mod, input.expression));
  const expected = expectedAt(mod, context, input.index, under, input.expression);
  // Spread into an object written in a call to a library whose type lets it read anything (`isEqual({ ...todo }, {})`):
  // every field the data has is handed, as the data itself would be (`libraryReadsAnything`).
  if (!context.fn && expected && libraryReadsAnything(mod, input, context, expected)) return;
  // At a place of the library's own type parameter (i18next's `t<T extends TOptions>(key, options: T)`): what the call's
  // other positions name of the data, or that nothing does, as for the data itself.
  if (!context.fn && input.spread && input.name === undefined && isCallLike(mod, node) && mod.facts.direct(given).length &&
    libraryKeys(mod, { ...input, spread: false }, context, true)) return;
  const wanted = expected && !isLoose(mod, expected) ? withoutNullish(mod, constraintOf(mod, expected)) : undefined;
  // The object as written: in place, or a const of this module holding it (`const props = { rows: todos }`).
  let written: Ast.Node | undefined;
  const writtenAs = () => {
    if (written) return written;
    written = skipOuter(mod, input.expression);
    const declaration = written.kind === mod.kind.Identifier ? declarationOf(mod, written) : undefined;
    if (declaration?.kind === mod.kind.VariableDeclaration && declaration.getSourceFile().fileName === mod.file && isConstName(mod, (declaration as Ast.VariableDeclaration).name) &&
        (declaration as Ast.VariableDeclaration).initializer) written = (declaration as Ast.VariableDeclaration).initializer!;
    return written;
  };
  // Only the properties its type has are passed; the type checker sees to the rest. For a library's, the lists of the data
  // first: one that cannot be seen is said once, by the name of its rows (`rowData`), not of its options (`gridOptions`).
  // (Of each alternative: `{...(flag ? { todo } : {})}` passes `todo`, which is no property of the union.)
  const parts = alternatives(mod, given);
  const typeUnder = (name: string) => mod.facts.propertyType(given, name) ?? parts.map((part) => mod.facts.propertyType(part, name)).find(Boolean);
  const properties = [...new Map(parts.flatMap((part) => mod.checker.getPropertiesOfType(part)).map((property) => [property.name, property])).values()].filter(({ name }) => !overridden.has(name));
  const fromPackage = !context.fn && properties.length > 0 && packageCode(mod, node);
  mod.facts.prefetchPropertyTypes(properties, fromPackage ? given : undefined, wanted);
  // What the object holds is asked of the properties the callee takes, together: an element's props are about 280.
  if (!fromPackage && wanted) mod.facts.prefetchPropertyTypes(properties.filter(({ name }) => mod.facts.propertyType(wanted, name)), given);
  const rows = (property: Sync.Symbol) => {
    const type = typeUnder(property.name);
    const list = type && withoutNullish(mod, type);
    return !!list && mod.facts.isList(list) && listItemTypes(mod, list).some((item) => mod.facts.direct(withoutNullish(mod, item)).length > 0);
  };
  const ordered = fromPackage ? [...properties.filter(rows), ...properties.filter((property) => !rows(property))] : properties;
  for (const property of ordered) {
    const name = property.name;
    // Spread into a place of a function of the project the checker types any (`<Row {...{ todo }} />` of `Row(props: any)`,
    // a member `todo: any`): TACTIQL1160, as for the prop written out (see `anyParameter`).
    const placed = expected && (expected.flags & mod.host.backend.sync.TypeFlags.Any ? expected : wanted && mod.facts.propertyType(wanted, name));
    if (placed && placed.flags & mod.host.backend.sync.TypeFlags.Any) {
      const type = typeUnder(name);
      const held = objectProperties(mod, writtenAs())?.get(name);
      if (type && mod.facts.carried(type).length && anyParameter(mod, context, input.index, held ?? input.expression, { prop: name, carried: true })) continue;
    }
    const slot = entry?.slots.find((candidate) => candidate.index === input.index &&
      (under === undefined ? candidate.path.length === 1 : candidate.path.length === 2 && candidate.path[0] === under) && candidate.path.at(-1) === name);
    const want = !slot && wanted ? mod.facts.propertyType(wanted, name) : undefined;
    // Nothing asked of a property neither a slot nor the parameter takes, unless a package's code is handed it.
    if (!slot && !want && !fromPackage) continue;
    const type = typeUnder(name);
    const carried = type ? mod.facts.carried(type) : [];
    // Schema data handed to code out of sight (a library's component or function), whatever type the checker gives the
    // spread's place (a class component's props have none here): see below.
    const library = fromPackage && !slot && carried.length > 0;
    if (!slot && !want && !library) continue;
    let member: Value;
    const value = valueOf();
    // A field with arguments the prop's type of some fields includes (`note` of `todo: Omit<Todo, 'id'>`): the type asks for
    // it, and a plain read cannot fetch it. Said once, naming the field and the type, with both ways out.
    if (under !== undefined && !slot && want && argumentsInProjection(mod, value, name, input, wanted!, under, context)) continue;
    if (value.param && !value.members?.has(name)) {
      // The caller's own props, passed on: their slots are the caller's fragments.
      const path: ParamPath = { ...value.param, path: [...value.param.path, name] };
      member = carried.length ? { targets: slotTarget(mod, path) } : { targets: EMPTY.targets, param: path };
    } else {
      member = memberOf(mod, value, name, input.expression, undefined);
    }
    // Handed to code out of sight (a library's component or function, `<DataGrid {...props} />`): the rows a library reads
    // by what the same call names, as when written as a property of their own (see `libraryKeys`).
    if (library && member.targets.length && type) {
      // Named as written where the spread's object is (`todos` of `{ rows: todos }`), else by its way (`props.rows`).
      const at = objectProperties(mod, writtenAs())?.get(name);
      const text = at ? shortText(mod, at) : `${shortText(mod, input.expression)}.${name}`;
      if (libraryKeys(mod, { index: input.index, name, expression: input.expression, spread: false, held: { targets: member.targets, type, text } }, context)) continue;
    }
    if (carried.length && !member.targets.length) {
      if (member.why === REPORTED) continue;
      // A fixture made in the code (`<Card {...{ todo: mock<Todo>({ ... }) }} />`, `{...props}` of a `const` holding one): it selects nothing.
      const held = objectProperties(mod, writtenAs())?.get(name);
      if (held && !member.why && madeHere(mod, held)) continue;
      // Columns the code makes, handed to a library beside its rows (`columnDefs: defs`): they hold no data, and what
      // they name or read of the rows is the rows' (see `libraryKeys`).
      if (library && held && madeColumns(mod, held, 0)) continue;
      // What a package handed the function back to an element of the same package (react-select's `components.Option`
      // given the `props` its `<Select>` passed an `Option` component): the package already holds the data.
      if (!slot && (handedBack ??= handedBackToPackage(mod, input.expression, node))) continue;
      reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
        `Cannot see what "${textOf(mod, input.expression)}" passes as "${name}" here, so the fields read from it cannot be added to the query` +
        `${member.why ? ` (${member.why})` : ''}. Pass "${name}" explicitly${input.spread ? ' after the spread' : ''}.`, { recipe: 'pass-explicitly' });
      continue;
    }
    if (slot) {
      if (member.targets.length) addSpread(mod, member.targets, slot, entry!, input.expression, node);
      continue;
    }
    if (!want) continue;
    // A prop the callee takes with some of a schema type's fields (`<Read {...props} />` of `{ todo }: { todo: Pick<Todo,
    // 'text' | 'author'> }`, see `projectedSlots`): what it reads of each member that is a whole schema object, spread on
    // what is passed there (of the caller's own props, the caller's fragment there). Its other fields are what the type
    // states, selected as for any prop typed so; nothing of it is out of sight.
    const deeper = under === undefined ? (entry?.slots ?? []).filter((other) => other.index === input.index && other.path.length === 2 && other.path[0] === name) : [];
    for (const slotBelow of deeper) {
      const inner = slotBelow.path[1]!;
      const held = member.param && !member.targets.length
        ? { targets: slotTarget(mod, { ...member.param, path: [...member.param.path, inner] }) }
        : memberOf(mod, member, inner, input.expression, undefined);
      if (held.targets.length) {
        addSpread(mod, held.targets, slotBelow, entry!, input.expression, node);
        continue;
      }
      // Nothing the compiler can trace is passed there (`<Show {...this.props} />` in a class component): said as for a
      // prop that is the schema type itself, above.
      if (member.targets.length || member.param || member.members || member.lazy || member.why === REPORTED) continue;
      reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
        `Cannot see what "${textOf(mod, input.expression)}" passes as "${name}" here, so the fields read from its "${inner}" cannot be added to ` +
        `the query${member.why ? ` (${member.why})` : ''}. Pass "${name}" explicitly${input.spread ? ' after the spread' : ''}.`, { recipe: 'pass-explicitly' });
      break;
    }
    sinkValue(mod, member, want, input.expression, deeper.length ? undefined : unseenAt(mod, context, { index: input.index, name }));
  }
}

/**
 * `<ShowRest todo={rest} />` of `{ todo }: { todo: Omit<Todo, 'id'> }`, where the type includes `note`, a field with
 * arguments: the type states what is selected, and a plain read of `note` has no value to select. TACTIQL1016 naming the
 * field and the type, with a Pick of what is read or the field left out as the fix.
 */
function argumentsInProjection(mod: ModuleAnalysis, value: Value, name: string, input: Input, wanted: Sync.Type, under: string, context: SinkContext): boolean {
  const typenames = [...new Set(value.targets.flatMap((target) => mod.schema.possibleTypes(target.set.type)))];
  const definition = typenames.map((typename) => mod.schema.field(typename, name)).find(Boolean);
  if (!definition?.args.length || readableWithout(definition)) return false;
  const callee = context.fn && functionName(mod, context.fn);
  reportPassedPick(mod, context.fn ? [context.fn] : [], input.expression,
    argumentsInTypeMessage(mod, input.expression, wanted, name, typenames.length === 1 ? typenames[0]! : value.targets[0]!.set.type,
      { as: under, reader: callee ? `the fields "${callee}" reads` : undefined }), wanted);
  return true;
}

/**
 * A field with arguments called of a value typed with some of a schema type's fields (`notification.artworksConnection({
 * first: 4 })` of a `Pick<Notification, 'artworksConnection'>`): no fragment is made of a value typed so, and the query of
 * who passes it cannot tell the arguments. Said once for the value; true where it is.
 */
export function calledOfPick(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  const callee = skipOuter(mod, call.expression) as Ast.PropertyAccessExpression;
  if (callee.kind !== mod.kind.PropertyAccessExpression) return false;
  const type = withoutNullish(mod, typeAt(mod, callee.expression));
  if (!(type.flags & mod.host.backend.sync.TypeFlags.Object) || mod.facts.direct(type).length) return false;
  const name = callee.name.text;
  const from = projectedFrom(mod, mod.checker.getPropertiesOfType(type));
  if (!from || !mod.schema.possibleTypes(from).some((typename) => mod.schema.field(typename, name)?.args.length)) return false;
  const receiver = skipOuter(mod, callee.expression);
  const holder = receiver.kind === mod.kind.Identifier ? declarationOf(mod, receiver) : undefined;
  const id = keyOf(holder ?? receiver);
  if (mod.calledPicks.has(id)) return true;
  mod.calledPicks.add(id);
  for (let at: Ast.Node | undefined = call.parent; at; at = at.parent) {
    if (!isFnNode(mod, at)) continue;
    mod.calledPicks.add(keyOf(at));
    // (One cause, one diagnostic: the one here names what to type.)
    for (const { site, said } of mod.passedPicks.get(keyOf(at)) ?? []) {
      mod.calledPicks.add(keyOf(site));
      const index = mod.diagnostics.indexOf(said);
      if (index >= 0) mod.diagnostics.splice(index, 1);
    }
    mod.passedPicks.delete(keyOf(at));
  }
  const written = mod.checker.typeToString(type).replaceAll('"', "'");
  const typename = pickedType(mod, written) ?? from;
  const text = shortText(mod, receiver);
  // (What a rest holds, `const { headline, ...rest } = item`, has a type no code writes.)
  const [what, way] = written.startsWith('{')
    ? [`holds some of the fields of ${typename}`, `Call ${name} of the ${typename} it is taken from, typed ${typename}, the schema type itself`]
    : [`is typed ${written}, some of the fields of ${typename}`, `Type "${text}" as ${typename}, the schema type itself`];
  reportAt(mod, 'error', codes.structuralArguments, callee,
    `"${text}" ${what}, and ${name} takes arguments: the query of who passes it cannot tell which this call gives, so nothing is fetched for it. ` +
      `${way}: the query then fetches what is read of it, ${name} with the arguments it is called with.`, { recipe: 'take-the-schema-type' });
  return true;
}

/** TACTIQL1016 where data is passed to `fns` typed with some of a schema type's fields, unless one of them says it where it calls the field. */
export function reportPassedPick(mod: ModuleAnalysis, fns: readonly FnNode[], site: Ast.Node, message: string, type: Sync.Type): void {
  if (mod.calledPicks.has(keyOf(site))) return;
  if (fns.some((fn) => mod.calledPicks.has(keyOf(fn)))) return void mod.calledPicks.add(keyOf(site));
  const count = mod.diagnostics.length;
  reportAt(mod, 'error', codes.structuralArguments, site, message, { recipe: projectionRecipe(mod, type) });
  const said = mod.diagnostics[count];
  if (said) for (const fn of fns) mod.passedPicks.set(keyOf(fn), [...(mod.passedPicks.get(keyOf(fn)) ?? []), { site, said }]);
}

/** The schema type a type of some of its fields is written with (`Pick<Node, 'note'>`, `Pick<Todo | User, 'note'>`). */
function pickedType(mod: ModuleAnalysis, written: string): string | undefined {
  const from = /^(?:Pick|Omit)<([\w |]+), /.exec(written)?.[1];
  return from?.split(' | ').every((name) => mod.schema.isComposite(name)) ? from : undefined;
}

/** The recipe beside `argumentsInTypeMessage`. */
function projectionRecipe(mod: ModuleAnalysis, type: Sync.Type): 'pick-what-is-read' | 'take-the-schema-type' {
  return mod.checker.typeToString(type).startsWith('Pick<') ? 'take-the-schema-type' : 'pick-what-is-read';
}

/**
 * TACTIQL1016 where the type the data is passed as is some of a schema type's fields (`Omit<Todo, 'id'>`) and includes one
 * that takes arguments: names the field and the type, and both ways out, a Pick of what is read or the field left out.
 */
export function argumentsInTypeMessage(mod: ModuleAnalysis, site: Ast.Node, type: Sync.Type, name: string, typename: string, place: { as?: string; reader?: string }): string {
  const written = mod.checker.typeToString(type).replaceAll('"', "'");
  const omitted = /^Omit<(\w+), (.+)>$/.exec(written);
  const holder = place.as === undefined ? 'it' : `"${place.as}"`;
  const lead = `"${textOf(mod, site)}" is passed ${place.as === undefined ? `where ${written} is expected,` : `as "${place.as}", typed ${written},`} which ` +
    `includes "${name}": ${name} takes arguments, so the query cannot fetch it as a plain field.`;
  // A Pick already: its reader calls the field, `todo.note({ locale })`.
  if (written.startsWith('Pick<')) {
    return `${lead} Type ${holder} ${pickedType(mod, written) ?? typename}, the schema type itself: the query then fetches what is read of it, ${name} with the arguments it is ` +
      `called with. Or leave ${name} out of ${written}.`;
  }
  return `${lead} Type ${holder} by ` +
    `${place.reader ?? 'the fields read of it'}, Pick<${typename}, ...>, or leave ${name} out ` +
    `${omitted ? `as well: Omit<${omitted[1]}, ${omitted[2]} | '${name}'>` : `of ${written}`}.`;
}

/**
 * Whether a spread's object is the parameter of the function it is written in, typed by the package whose element or
 * function it is spread into: props that package hands the function (react-select's `OptionProps`, given to an `Option`
 * component in place or in another module), handed back to it (`<components.Option {...props}>`). Its type is the
 * only evidence of who calls the function where that is another module.
 */
export function handedBackToPackage(mod: ModuleAnalysis, expression: Ast.Node, node: CallLike): boolean {
  const k = mod.kind;
  const spread = skipOuter(mod, expression);
  if (spread.kind !== k.Identifier) return false;
  const parameter = declarationOf(mod, spread);
  if (parameter?.kind !== k.Parameter || !isFnNode(mod, parameter.parent)) return false;
  // Called by the package, not by the project: a function literal written where the package is handed it (a prop of its
  // element, a member of an object there, an argument of its call), or a function of this module no code calls or renders
  // (`onlyHandedOn`), whose props are then not the project's (`<AgWhole rowData={todos} />` renders one typed by AG Grid's).
  const fn = parameter.parent as FnNode;
  let site: Ast.Node = fn;
  while (site.parent && (isWrapper(mod, site.parent) || site.parent.kind === k.ConditionalExpression)) site = site.parent;
  if (isFunctionLiteral(mod, fn) && site.parent?.kind !== k.VariableDeclaration) {
    let at: Ast.Node | undefined = site.parent;
    for (let depth = 0; at?.kind === k.PropertyAssignment && depth < 4; depth++) at = at.parent?.parent;
    const owner = at?.kind === k.JsxExpression && at.parent?.kind === k.JsxAttribute ? at.parent.parent.parent
      : at?.kind === k.CallExpression ? at : undefined;
    if (!owner || !packageCode(mod, owner as CallLike)) return false;
  } else if (!onlyHandedOn(mod, fn, site)) return false;
  const type = withoutNullish(mod, typeAt(mod, parameter));
  const symbol = type.getAliasSymbol() ?? type.getSymbol();
  const typed = symbol?.declarations[0]?.resolve();
  const element = isCallLike(mod, node) ? signatureOf(mod, node).declaration?.resolve()
    : tagComponent(mod, node).fn ?? declarationOf(mod, (node as Ast.JsxOpeningLikeElement).tagName);
  const own = typed && packageOf(mod, typed);
  return !!own && !!element && own === packageOf(mod, element);
}

/**
 * For `handedBackToPackage`: whether a function of this module (a declaration, or a `const` of a literal, `site`) is not
 * exported and no code of the module calls or renders it by its name, so that only what it is handed to calls it. One
 * another module may import is not known here.
 */
function onlyHandedOn(mod: ModuleAnalysis, fn: FnNode, site: Ast.Node): boolean {
  const k = mod.kind;
  if (fn.getSourceFile().fileName !== mod.file) return false;
  const holder = fn.kind === k.FunctionDeclaration ? fn : site.parent?.kind === k.VariableDeclaration ? site.parent.parent?.parent : undefined;
  const named = fn.kind === k.FunctionDeclaration ? (fn as Ast.FunctionDeclaration).name : (site.parent as Ast.VariableDeclaration | undefined)?.name;
  if (!holder || named?.kind !== k.Identifier) return false;
  if ((holder as Ast.FunctionDeclaration).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) return false;
  const name = (named as Ast.Identifier).text;
  let used = false;
  const visit = (node: Ast.Node): void => {
    if (used) return;
    if (node.kind === k.Identifier && (node as Ast.Identifier).text === name && !same(node, named)) {
      const parent = node.parent;
      // A call, a render, or a way out of the module (`export { name }`, `export default name`).
      if ((parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).expression, node)) ||
        ((parent?.kind === k.JsxOpeningElement || parent?.kind === k.JsxSelfClosingElement) && same((parent as Ast.JsxOpeningElement).tagName, node)) ||
        parent?.kind === k.ExportSpecifier || parent?.kind === k.ExportAssignment) used = true;
    }
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
  return !used;
}

/** The package a declaration is in: its directory under node_modules (`@types/x` is `x`'s), or the module a `declare module 'x'` names. */
function packageOf(mod: ModuleAnalysis, declared: Ast.Node): string | undefined {
  const path = declared.getSourceFile().fileName.replace(/\\/g, '/');
  const own = ownPackageOf(path);
  if (own) return own;
  const found = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path)?.[1];
  if (found) return found.startsWith('@types/') ? found.slice(7).replace(/^(.+)__/, '@$1/') : found;
  return ambientModuleOf(mod, declared);
}

/** Whether a declaration is of a test's assertion package (`ASSERTION_PACKAGES`), by its package or `declare module`. */
export function assertionPackage(mod: ModuleAnalysis, declared: Ast.Node): boolean {
  return [packageOf(mod, declared), ambientModuleOf(mod, declared)].some((name) => !!name && ASSERTION_PACKAGES.has(name));
}

/** The `declare module 'name'` a declaration is in (`assert` of @types/node, a stub of a package). */
function ambientModuleOf(mod: ModuleAnalysis, declared: Ast.Node): string | undefined {
  for (let at: Ast.Node | undefined = declared.parent; at; at = at.parent) {
    if (at.kind === mod.kind.ModuleDeclaration && (at as Ast.ModuleDeclaration).name.kind === mod.kind.StringLiteral) {
      return ((at as Ast.ModuleDeclaration).name as Ast.StringLiteral).text;
    }
  }
  return undefined;
}

