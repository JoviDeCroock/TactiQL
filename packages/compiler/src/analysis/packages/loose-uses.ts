/**
 * What the body of a function does with a parameter typed loosely, and the diagnostic when it cannot be followed.
 */
import type { FnNode, Input, SinkContext, Target } from '../analysis-types.ts';
import { readableWithout } from '../analyze-functions.ts';
import { HOOKS_THAT_DO_NOT_THROW, QUIET_ANY_CALLEES } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { checkBody, type EffectRead, type Effects, type GenericFn, type LooseRelations, type Relations } from '../generic-effects.ts';
import { holderStarts } from '../loose-flows.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { usesOf } from '../argument-sites.ts';
import { isConstName } from '../bindings/assignments.ts';
import { bodyRelations, boundKey } from './generic-summaries.ts';
import { looseData, looseEffectsOf, loosePlaces, looselyTyped, narrows } from './loose-places.ts';
import { signatureOf, typeAt } from '../checker-access.ts';
import { resolve, union } from '../resolution/traced-values.ts';
import { shortText } from '../provenance.ts';
import { isCallLike, isFnNode, isFunctionLiteral, reportAt, skipOuter } from '../syntax-helpers.ts';
import { functionName } from '../module-syntax.ts';
import { carriedAt, helperCalls } from '../owners/parameter-types.ts';
import { summaryOf } from '../returns/summaries.ts';
import { libraryHook } from '../hoisting/quiet-code.ts';
import { packageCode, tagComponent } from '../spreads/returned-items.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { followHanded, listItem, rowTargets } from '../spreads/handed-functions.ts';
import { fieldsToHand, selectPath, unseenAside } from './unnamed-fields.ts';
import { promiseUse } from '../ambient-values.ts';
import { isPlainOperand } from './sinks.ts';
import { isExternalCallLike } from '../owners/callbacks-given.ts';
import { lineIn } from '../resolution/lost-reads.ts';
import { skipOuterUp } from '../bindings/container-puts.ts';
import { reportEscape } from './generic-calls.ts';
import { keptLoosely } from './unnamed-members.ts';

/** React's and Preact's hooks that give back what they are given. */
const HOOKS_THAT_KEEP = new Set(['useState', 'useRef', 'useReducer', 'useDeferredValue']);

export function looseUseOf(mod: ModuleAnalysis, fn: FnNode, node: Ast.Node, path: readonly string[] = [], items = false): Effects {
  const found = holderStarts(fn as GenericFn, node, path, items ? 'list' : 'item',
    { kind: mod.kind, uses: (name) => usesOf(mod, name), isConst: (name) => isConstName(mod, name) });
  const effects = checkBody(fn as GenericFn, bodyRelations(mod, fn, 0,
    (item) => looselyTyped(mod, typeAt(mod, item)), () => {}, looseRelations(mod)),
    { index: -1, items, starts: found.starts });
  return found.unfollowed
    ? { ...effects, unresolved: [...effects.unresolved, { at: found.unfollowed, why: 'it takes apart the object holding the data', kind: 'unfollowed' }] }
    : effects;
}

/** Follow a loosely typed value from the expression that supplies it,
 * just as a loosely typed parameter is followed from its uses. */
export function checkLooseUse(mod: ModuleAnalysis, node: Ast.Node, given: Ast.Node, type: Sync.Type, own = false): void {
  const targets = resolve(mod, given).targets;
  if (!targets.length && !own) return;
  const typeText = mod.checker.typeToString(type);
  const lead = `"${shortText(mod, node)}" holds query data typed ${typeText}`;
  const lost = () => reportAt(mod, 'error', codes.slotNotTraceable, node,
    `${lead}. The compiler cannot follow its fields where the value goes. Use the generated type, or read the fields before returning the value.`,
    { recipe: 'type-with-fields' });
  let fn = node.parent;
  while (fn && !isFnNode(mod, fn)) fn = fn.parent;
  if (!fn || !targets.length) {
    lost();
    return;
  }
  const effects = looseUseOf(mod, fn, node);
  const typenames = [...new Set(targets.map((target) => target.set.type))];
  const followed = sayLoose(mod, effects, { expression: node, typenames, targets, lead,
    name: functionName(mod, fn) ?? 'this function', list: false, fn });
  // A named function that returns this data directly has its own consumers.
  const returns = effects.transfers.some((value) => !carriedAt(mod, value).length);
  const linked = returns && functionName(mod, fn) && summaryOf(mod, fn).some((item) => item.kind === 'query' || item.kind === 'slot' || (item.kind === 'object' && !!item.from));
  if ((!followed && effects.reads.length) || (returns && !linked) ||
    effects.unresolved.some((use) => use.kind === 'escape')) lost();
}

/** What the walk of data typed loosely asks about the code it is handed to (see `LooseRelations`). */
export function looseRelations(mod: ModuleAnalysis): LooseRelations {
  const k = mod.kind;
  return {
    handed: (call) => {
      const signature = signatureOf(mod, call);
      const declaration = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
      const node = declaration?.resolve();
      // A type guard or assertion (`isIssue(value: unknown): value is Issue`) tells what the value is.
      if ((node as { type?: Ast.Node } | undefined)?.type?.kind === k.TypePredicate) return 'quiet';
      const callee = skipOuter(mod, call.expression);
      const owner = callee.kind === k.PropertyAccessExpression ? skipOuter(mod, (callee as Ast.PropertyAccessExpression).expression) : undefined;
      const member = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
        : callee.kind === k.Identifier ? (callee as Ast.Identifier).text : undefined;
      const ownerName = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
      const qualified = ownerName ? `${ownerName}.${member}` : member;
      const library = !!declaration && /[\\/]lib\.[\w.]+\.d\.ts$/.test(declaration.path);
      if (library && qualified !== undefined && (QUIET_ANY_CALLEES.has(qualified) || ownerName === 'console')) return 'quiet';
      // React's and Preact's hooks keep their dependencies to compare them.
      // (What a state or a ref typed any keeps is read untyped where the hook is called, `useState<any>(todo)`.)
      const kept = !owner || ownerName === 'React' ? HOOKS_THAT_KEEP.has(member ?? '') : false;
      if (kept && call.arguments?.[0] && (mod.checker.getContextualType(call.arguments[0])?.flags ?? 0) & mod.host.backend.sync.TypeFlags.Any) return undefined;
      // (`use(promise)` gives back what the promise holds: read, or handed on, where it is called.)
      if (call.kind === k.CallExpression && promiseUse(mod, call as Ast.CallExpression)) return undefined;
      if (call.kind === k.CallExpression && (libraryHook(mod, call as Ast.CallExpression) || (member !== undefined && !owner && HOOKS_THAT_DO_NOT_THROW.has(member)))) return 'quiet';
      return packageCode(mod, call) ? `"${shortText(mod, callee)}"` : undefined;
    },
  };
}

/** What an element does with data typed loosely it is handed (see `Relations.element`). */
export function looseElement(mod: ModuleAnalysis, depth: number, opening: Ast.JsxOpeningLikeElement, name: string | undefined, role: 'item' | 'list' | 'box'): ReturnType<Relations['element']> {
  const k = mod.kind;
  const tag = opening.tagName;
  // An element of the page (`<p title={x}>`): what it is given is turned into a string, no field read.
  if (tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return 'quiet';
  const component = tagComponent(mod, opening);
  if (component.packaged) return { outside: `<${shortText(mod, tag)}>` };
  const fn = component.fn;
  if (!fn?.body || name === undefined || role === 'box' || isExternalPath(fn.getSourceFile().fileName)) return undefined;
  const props = fn.parameters[0];
  if (!props) return 'quiet';
  const own = mod.facts.propertyType(withoutNullish(mod, typeAt(mod, props)), name);
  if (!own) return 'quiet';
  const list = role === 'list';
  const item = list ? listItem(mod, withoutNullish(mod, own)) : undefined;
  const { Any } = mod.host.backend.sync.TypeFlags;
  const untyped = !!(own.flags & Any) || !!((item?.flags ?? 0) & Any);
  if (untyped || looselyTyped(mod, own) || (item && looselyTyped(mod, item))) {
    const items = list && !(own.flags & Any) && !looselyTyped(mod, own);
    const effects = looseEffectsOf(mod, fn, 0, [name], items, depth + 1);
    if (!effects || !list || items) return effects ? { effects } : undefined;
    // (A list at a prop typed any, `p.rows[0].name`: read by its index, the item's fields after it.)
    const indexed = (step: EffectRead['path'][number] | undefined) => !!step && 'names' in step && step.names.every((each) => /^\d+$/.test(each));
    return { effects: { ...effects, reads: effects.reads.map((read) => (indexed(read.path[0]) ? { ...read, path: read.path.slice(1) } : read)) } };
  }
  // Typed any there (read untyped), or by a type parameter: not followed. Typed otherwise, it takes the data only
  // through a cast, said where the cast is.
  const { TypeFlags } = mod.host.backend.sync;
  return withoutNullish(mod, own).flags & (TypeFlags.Any | TypeFlags.TypeParameter) ? undefined : 'quiet';
}

/**
 * Schema data handed to a function or component of the project at a place typed loosely (see loose-flows.ts): what its
 * body reads of the data there is selected, and where the body hands it on decides what is said at the hand-off, as for
 * the same data handed there in typed code: whole to the language's readers of every field, TACTIQL1351; to a package's
 * function or element, which may read any field, TACTIQL1352; a use the walk does not follow, TACTIQL1007. True when it
 * selected or said something; false leaves the data to what follows (TACTIQL1096 where nothing reads it).
 */
export function followLoose(mod: ModuleAnalysis, input: Input, context: SinkContext): boolean {
  const fn = context.fn;
  if (!fn?.body || isExternalPath(fn.getSourceFile().fileName) || input.spread || input.nested?.length || narrows(mod, fn)) return false;
  const call = isCallLike(mod, context.node);
  const index = call ? input.index : 0;
  const parameter = fn.parameters[index];
  if (!parameter || parameter.dotDotDotToken) return false;
  let own: Sync.Type | undefined = typeAt(mod, parameter);
  const prefix = input.name !== undefined ? [input.name] : [];
  if (input.name !== undefined) own = mod.facts.propertyType(withoutNullish(mod, own), input.name);
  if (!own) return false;
  // (Data typed loosely where it is handed, `todo as unknown`: the place takes it whole.)
  const typed = carriedAt(mod, input.expression);
  const typenames = typed.length ? typed : looseData(mod, input.expression);
  if (!typenames.length) return false;
  const whole = withoutNullish(mod, own);
  const places = typed.length ? loosePlaces(mod, typeAt(mod, input.expression), own, prefix, 0)
    : looselyTyped(mod, whole) || (mod.facts.isList(whole) && !!listItem(mod, whole) && looselyTyped(mod, listItem(mod, whole)!))
      ? [{ path: prefix, items: mod.facts.isList(withoutNullish(mod, typeAt(mod, input.expression))) && !looselyTyped(mod, whole) }] : [];
  if (places !== 'deep' && !places.length) return false;
  const data = shortText(mod, input.expression);
  const callee = call ? `"${shortText(mod, (context.node as Ast.CallExpression).expression)}"` : `<${shortText(mod, (context.node as Ast.JsxOpeningLikeElement).tagName)}>`;
  const tag = call ? undefined : shortText(mod, (context.node as Ast.JsxOpeningLikeElement).tagName);
  const place = input.name !== undefined ? (call ? `"${input.name}" of its argument` : `<${tag} ${input.name}>`)
    : parameter.name.kind === mod.kind.Identifier ? `its parameter "${shortText(mod, parameter.name)}"` : `its argument ${index + 1}`;
  const typeText = mod.checker.typeToString(own);
  const handed = withoutNullish(mod, typeAt(mod, input.expression));
  const list = mod.facts.isList(handed) && !mod.checker.isTupleType(handed);
  const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
  if (places === 'deep') {
    reportAt(mod, 'error', codes.slotNotTraceable, input.expression,
      `"${data}" holds ${typenames.join(' | ')} data handed to ${callee} as ${place}, typed ${typeText}, below a list's items where the compiler does ` +
        `not follow what ${callee} does with it, so what is read of it there is not fetched. Type that place with the data's type (${typenames.join(' | ')}), ` +
        'or hand it the fields it needs as plain objects.',
      { recipe: 'type-with-fields' });
    return true;
  }
  const targets = resolve(mod, input.expression).targets;
  if (!targets.length) return false;
  let said = false;
  mod.followedLoosely.add(input.expression);
  for (const { path, items } of places) {
    const effects = looseEffectsOf(mod, fn, index, path, items, 0);
    if (!effects) continue;
    keptLoosely(mod, input.expression, typenames, fn, index, path, effects);
    // (The data itself at the place, or held below it, `[todo, 1]` at `readonly [unknown, number]`: no fix written for that.)
    const itself = path.length === prefix.length;
    const shown = fieldsToHand(mod, typenames);
    const inner = skipOuter(mod, input.expression);
    const base = shortText(mod, inner);
    const fix = !itself ? undefined : list ? `${isPlainOperand(mod, inner) ? base : `(${base})`}.map((${item}) => ({ ${shown.map((field) => `${field}: ${item}.${field}`).join(', ')} }))`
      : `{ ${shown.map((field) => `${field}: ${isPlainOperand(mod, inner) ? base : `(${base})`}.${field}`).join(', ')} }`;
    said = sayLoose(mod, effects, { expression: input.expression, typenames, targets,
      lead: `"${data}" ${itself ? 'is' : 'holds'} ${typenames.join(' | ')} data handed to ${callee} as ${place}, typed ${typeText}`,
      name: callee, list: list && itself, fn, ...(fix ? { fix } : {}), ...(call && context.node.kind === mod.kind.CallExpression ? { call: context.node as Ast.CallExpression, input } : {}) }) || said;
  }
  return said;
}

/**
 * A function written as an argument of a call of code out of sight (`todos.map((row: unknown) => track(row))`), or of a
 * generic helper of the project that calls it with the data handed alongside, whose parameter the code types loosely: what the call hands it is followed into its body (`followHanded`, `followLoose`).
 */
export function looseLiterals(mod: ModuleAnalysis, node: Ast.CallExpression | Ast.NewExpression, inputs: readonly Input[], receiver: Ast.Node | undefined): void {
  const literals = (node.arguments ?? []).flatMap((argument, index) => {
    const literal = skipOuter(mod, argument);
    return isFunctionLiteral(mod, literal) && (literal as FnNode).parameters.some((parameter) => !!parameter.type) ? [{ literal: literal as FnNode, index, argument }] : [];
  });
  if (!literals.length) return;
  // (Or of a generic helper of the project that calls it with the data handed alongside, see `helperCalls`.)
  const external = isExternalCallLike(mod, node);
  const others = inputs.filter((other) => !other.spread && !isFunctionLiteral(mod, skipOuter(mod, other.expression))).map((other) => other.expression);
  for (const { literal, index, argument } of literals) {
    if (!external && !helperCalls(mod, node, { index, name: undefined })) continue;
    const loose = (at: number) => !!literal.parameters[at]?.type && looselyTyped(mod, typeAt(mod, literal.parameters[at]!));
    if (!literal.parameters.some((_, at) => loose(at))) continue;
    const input: Input = { index, name: undefined, expression: argument, spread: false };
    followHanded(mod, node, input, literal, undefined, rowTargets(mod, union(mod, [receiver, ...others])), argument, loose);
  }
}

/**
 * What `followLoose` and `followHanded` say of the effects of a walk of data typed loosely (see loose-flows.ts), at the
 * data handed: its reads selected, its uses out of sight said as the same data handed there in typed code would be.
 * `call` and `input`: the call of the project function that takes it, whose arguments bind its keys and escapes. True
 * when it selected or said something.
 */
export function sayLoose(mod: ModuleAnalysis, effects: Effects, at: { expression: Ast.Node; typenames: readonly string[]; targets: readonly Target[]; lead: string; name: string;
  list: boolean; fn: FnNode; fix?: string; call?: Ast.CallExpression; input?: Input; read?: Ast.Node | undefined; grown?: string | undefined }): boolean {
  const { expression, typenames, targets, lead, name, list, fn, call, input } = at;
  const typed = `${typenames.join(' | ')}${list ? '[]' : ''}`;
  const instead = at.fix ? `hand it the fields it needs as a plain object: ${at.fix}${unseenAside(at.fix)}` : 'hand it plain objects of the fields it needs';
  let said = false;
  let selected = false;
  // What the body reads of the data (narrowed by `in`, cast): selected, as a read of a parameter typed so would be.
  for (const read of effects.reads) {
    const names: string[] = [];
    for (const step of read.path) {
      if ('names' in step && step.names.length === 1) names.push(step.names[0]!);
      else if ('parameter' in step && call) {
        const bound = boundKey(mod, step, call, fn);
        if (bound?.length !== 1) break;
        names.push(bound[0]!);
      } else break;
    }
    if (names.length !== read.path.length) {
      reportAt(mod, 'error', codes.computedKey, expression,
        `Cannot tell which field is read: ${lead}, and ${name} reads it by a key the compiler cannot tell ("${shortText(mod, read.at)}", ${lineIn(mod, read.at)}). ` +
          `Read it by a literal field name, or ${instead}.`,
        { recipe: 'type-key' });
      said = true;
      continue;
    }
    // (Paths below the data, through a list's index: the item's fields.)
    const fields = names.filter((each, at) => !(list && at === 0 && /^\d+$/.test(each)));
    let types: readonly string[] = typenames;
    let ok = fields.length > 0;
    for (const [at, field] of fields.entries()) {
      const found = types.map((type) => mod.schema.field(type, field));
      const given = found.find((each) => !!each);
      // (No type of the data has it: nothing to fetch.)
      if (!given) {
        ok = false;
        break;
      }
      if (found.some((each) => !!each?.args.length && !readableWithout(each))) {
        reportAt(mod, 'error', codes.structuralArguments, expression,
          `${lead}, and ${name} reads "${fields.slice(0, at + 1).join('.')}" of it as a plain property ("${shortText(mod, read.at)}", ${lineIn(mod, read.at)}), but ${field} ` +
            `takes arguments. Call ${field}({ ... }) where the data is and pass the result instead.`,
          { recipe: 'call-and-pass' });
        said = true;
        ok = false;
        break;
      }
      const composite = mod.schema.compositeFieldType(given);
      if (!composite) break;
      if (at === fields.length - 1) {
        reportAt(mod, 'error', codes.slotNotTraceable, expression,
          `${lead}, and ${name} reads "${fields.join('.')}" of it ("${shortText(mod, read.at)}", ${lineIn(mod, read.at)}), an object whose own reads the compiler ` +
            `does not follow there, so they are not fetched. Type that place with the data's type (${typed}), or ${instead}.`,
          { recipe: 'type-with-fields' });
        said = true;
        ok = false;
        break;
      }
      types = mod.schema.possibleTypes(composite);
    }
    if (!ok) continue;
    // (Of a prop, at its attribute: `<Row todo={q.todo({ id })!} />` starts the read of the query where the value starts.)
    const holder = skipOuterUp(mod, expression.parent);
    const attribute = holder.kind === mod.kind.JsxExpression && holder.parent?.kind === mod.kind.JsxAttribute ? holder.parent : undefined;
    selectPath(mod, targets, typenames, fields, expression, name, call ?? attribute ?? at.read ?? expression);
    selected = true;
  }
  const whole = effects.unresolved.find((each) => each.kind === 'whole');
  if (whole) {
    reportAt(mod, 'error', codes.wholeRead, expression,
      `${lead}, and ${name} hands it whole to ${whole.reader} ("${shortText(mod, whole.at)}", ${lineIn(mod, whole.at)}), ` +
        `which ${whole.lists ? 'lists' : 'reads'} every field the object has. The query selects the fields code reads by name, and "every field" is no ` +
        `selection, so it would get only what other code happens to read. Name the fields in ${name}, or ${instead}.`,
      { recipe: whole.lists ? 'read-fields-by-name' : 'name-the-fields' });
    said = true;
  }
  // (Also a function of the project with no body to look into, given it at a place typed to take anything: `loose`.)
  const outside = effects.unresolved.find((each) => each.kind === 'outside' || each.kind === 'loose');
  if (outside) {
    const reader = outside.kind === 'loose' ? `"${outside.reader}" as ${outside.place}, typed ${outside.typed}` : outside.reader;
    reportAt(mod, 'error', codes.libraryAny, expression,
      `${lead}, and ${name} hands it to ${reader} ("${shortText(mod, outside.at)}", ${lineIn(mod, outside.at)}), which lets it read any field, and the ` +
        'compiler cannot see which it reads: only the fields the code names are fetched, so a field it reads would be missing at run time. ' +
        `Type that place with the data's type (${typed}), or ${instead}.`,
      { recipe: list ? 'map-to-fields' : 'hand-the-fields' });
    said = true;
  }
  const key = effects.unresolved.find((each) => each.kind === 'key');
  if (key) {
    reportAt(mod, 'error', codes.computedKey, expression,
      `Cannot tell which field is read: ${lead}, and ${name} ${key.why.replace(/^it /, '')} ("${shortText(mod, key.at)}", ${lineIn(mod, key.at)}). ` +
        `Read it by a literal field name, or ${instead}.`,
      { recipe: 'type-key' });
    said = true;
  }
  if (call && input) {
    for (const escape of effects.unresolved.filter((each) => each.kind === 'escape')) {
      reportEscape(mod, escape, input, call, fn);
      said = true;
    }
  }
  // A use the walk does not follow (a function it does not see into, a store): what is read there is not known.
  const other = whole || outside || key ? undefined
    : effects.unresolved.find((each) => each.kind === 'unfollowed' || each.kind === 'shape' || each.kind === 'beside' || (each.kind === 'escape' && !call));
  if (other) {
    reportAt(mod, 'error', codes.slotNotTraceable, expression,
      `${lead}, and in ${name} ${other.why} ("${shortText(mod, other.at)}", ${lineIn(mod, other.at)}), where the compiler does not follow it, ` +
        `so what is read of it there is not fetched. ${at.grown ? `Give the list it is put in a type: ${at.grown}` : `Type that place with the data's type (${typed}), or ${instead}`}.`,
      { recipe: at.grown ? 'type-the-list' : 'type-with-fields' });
    said = true;
  }
  return said || selected;
}

