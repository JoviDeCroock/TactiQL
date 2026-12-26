/**
 * The fields of an optimistic literal written as values rather than selected objects: lists
 * written whole, fields with arguments, and objects without key fields under an object with
 * them, which are patched. What each writes is selected like any written field, and checked
 * against what the queries read there once the project is linked.
 */
import { getNamedType, getNullableType, isCompositeType, isListType, type GraphQLField } from 'graphql';
import type { Ast } from '../checker/backend.ts';
import { codes } from '../diagnostics/diagnostics.ts';
import { createSelectionSet, type DataSource, type OptimisticValue, type SelectionSet, type ValuePlain, type WrittenObject } from '../ir.ts';
import type { Lazy } from '../checker/text-reads.ts';
import { alternatives, mergingAt, inlineSet, keylessType, type ListOptionsHost, objectShape, type OptimisticHost, returnedExpressions } from './optimistic.ts';
import { mergeValues } from './optimistic-shapes.ts';

/** What a field of an object written in an optimistic value is: per type of the object, its definition and the set it is selected in. */
interface Owner {
  readonly owner: string;
  readonly definition: GraphQLField<unknown, unknown>;
  readonly set: SelectionSet;
}

/**
 * A field of an object with key fields written as a value (see `OptimisticValue`): a list of a
 * type without key fields, written whole as a list literal (spreads of lists, conditions between
 * them) or `xs.map((x) => ({ ... }))`; an object of such a type, whose written fields are patched;
 * a field with arguments, one value for every set of them, or a function of each set
 * (`reactors: (args) => ({ totalCount })`). Selected like any written field; what the project's
 * queries read below a list or a field with arguments is selected once linked (`whole`), and what
 * is written there is checked against it then (`valueCheck`).
 */
export function valueField(
  host: ListOptionsHost,
  entry: { property: Ast.Node; value: Ast.Node },
  name: string,
  owners: readonly Owner[],
  where: string,
  check?: { values: WrittenObject[]; data: { text: string; sources: Lazy<readonly DataSource[]> }[]; plain: ValuePlain[] },
): OptimisticValue | undefined {
  const k = host.kind;
  const definition = owners[0]!.definition;
  const named = getNamedType(definition.type);
  const composite = isCompositeType(named);
  const list = isListType(getNullableType(definition.type));
  const args = definition.args.length > 0;
  const at = `${where}.${name}`;
  // An object with arguments is patched like one without, once per set of them (`perSet`).
  const perSet = args && composite && !list;
  const whole = list || (args && !perSet);
  const targets: SelectionSet[] = [];
  for (const { owner, set } of owners) {
    const target = owner === set.type ? set : inlineSet(set, owner);
    let selected = target.fields.get(name);
    if (!selected) target.fields.set(name, (selected = { key: name, name, args: [], set: composite ? createSelectionSet(named.name) : undefined, cond: null, note: 'in an optimistic value' }));
    if (whole) selected.whole = true;
    if (perSet) selected.perSet = true;
    if (selected.set) targets.push(selected.set);
  }
  let written: Ast.Node[] = [entry.value];
  const node = host.skipOuter(entry.value);
  const fn = node.kind === k.ArrowFunction || node.kind === k.FunctionExpression;
  if (fn) {
    const returned = args ? returnedExpressions(host, node as Ast.ArrowFunction) : undefined;
    if (!returned?.length) {
      host.report(codes.optimisticLiteral, entry.value,
        args
          ? `Write the function for "${name}" in ${where} so the compiler sees what it returns: an expression body, ` +
            `(args) => ({ ... }), or return statements with a value, not "${host.text(entry.value).split('\n')[0]}".`
          : `"${name}" takes no arguments, so ${at} is one value, not a function: write the value itself.`, args ? 'literal' : 'nested-literal');
      return undefined;
    }
    written = returned;
  }
  // One value for every set of arguments: right while the project reads the field with one set.
  const own = !check;
  check ??= { values: [], data: [], plain: [] };
  if (args && !fn) check.plain.push({ owners: owners.map((each) => each.owner), field: name, start: host.start(entry.property), end: entry.property.end });
  const out: OptimisticValue = whole ? { whole: true, ...(args ? { args: true } : {}) } : args ? { args: true } : {};
  let ok = true;
  if (composite) {
    for (const value of written) {
      for (const arm of alternatives(host, value).nodes) {
        const items = list ? valueItems(host, arm) : [arm];
        if (!items) {
          ok = false;
          host.report(codes.optimisticList, arm,
            `Write "${name}" in ${where} as a list the compiler can see the items of: a list literal of objects ([{ ... }], ` +
            `spreading lists, ...(c ? [] : [{ ... }])), or ${host.text(arm).length < 40 ? host.text(arm) : 'items'}.map((item) => ({ ... })), ` +
            `not "${host.text(arm)}": a list of ${named.name}, which has no key fields, replaces the list on screen whole, ` +
            `so each item has to have what the queries read of it.`, 'whole');
          continue;
        }
        for (const item of items) {
          const choices = alternatives(host, item);
          if (choices.empty && list) {
            ok = false;
            host.report(codes.optimisticList, item,
              `An item of "${name}" in ${where} cannot be nothing ("${host.text(item)}" may be null, undefined or false): ` +
              'the list would hold it. Leave it out of the list: ...(c ? [{ ... }] : []).', 'whole');
            continue;
          }
          for (const one of choices.nodes) {
            const object = host.skipOuter(one);
            if (object.kind === k.ObjectLiteralExpression) {
              if (whole) {
                const each = valueObject(host, one, named.name, targets, `${at}`, check);
                if (each) check.values.push(each);
                else ok = false;
              } else {
                const part = partObject(host, one, named.name, targets, at, check, perSet);
                // Each arm of a condition writes fields of its own.
                if (part) Object.assign(out, mergeValues({ values: out.values, fields: out.fields }, part, mergingAt(host, value, where), name));
                else ok = false;
              }
            } else {
              // Query data: an item of the list on screen (`g`), or the list itself filtered.
              check.data.push({ text: host.text(one), sources: host.dataSources(dataBase(host, one)) });
            }
          }
        }
      }
    }
  }
  if (!ok) return undefined;
  // A field with arguments is checked even with nothing in it to check: a read of it with a variable argument is (TACTIQL1371).
  if (own && (whole || perSet) && (args || check.values.length || check.data.length || check.plain.length)) {
    host.valueCheck!({
      where: /\w+\(\)/.exec(where)?.[0] ?? where,
      path: at.replace(/^.*\w+\(\)\.?/, '') || name,
      field: name,
      parents: [...new Set(owners.flatMap((each) => host.schema.possibleTypes(each.owner)))],
      start: host.start(entry.property),
      end: entry.property.end,
      ...check,
      ...(perSet ? { part: true as const } : {}),
    });
  }
  return out;
}

/** The query data a list or item written in a value is made from: `xs` of `xs.filter(...)`, `[...xs]`. */
function dataBase(host: OptimisticHost, value: Ast.Node): Ast.Node {
  const k = host.kind;
  let node = host.skipOuter(value);
  for (;;) {
    if (node.kind === k.ArrayLiteralExpression) {
      const elements = (node as Ast.ArrayLiteralExpression).elements;
      if (elements.length !== 1 || elements[0]!.kind !== k.SpreadElement) return node;
      node = host.skipOuter((elements[0] as Ast.SpreadElement).expression);
      continue;
    }
    if (node.kind !== k.CallExpression) return node;
    const callee = host.skipOuter((node as Ast.CallExpression).expression);
    if (callee.kind !== k.PropertyAccessExpression) return node;
    const method = (callee as Ast.PropertyAccessExpression).name.text;
    if (!['filter', 'slice', 'toSorted', 'toReversed', 'sort', 'reverse'].includes(method)) return node;
    node = host.skipOuter((callee as Ast.PropertyAccessExpression).expression);
  }
}

/**
 * The items of a list written whole in a value: those of a list literal, spreading lists (and
 * conditions between them, `...(c ? [] : [{ ... }])`), what the callback of `xs.map(...)` or
 * `flatMap` returns, or query data (`xs.filter(...)`, the list on screen, which is one item here:
 * its items are what it is). Undefined for anything else.
 */
function valueItems(host: OptimisticHost, value: Ast.Node): Ast.Node[] | undefined {
  const k = host.kind;
  const node = host.skipOuter(value);
  if (node.kind === k.ArrayLiteralExpression) {
    const items: Ast.Node[] = [];
    for (const element of (node as Ast.ArrayLiteralExpression).elements) {
      if (element.kind !== k.SpreadElement) {
        items.push(element);
        continue;
      }
      for (const arm of alternatives(host, (element as Ast.SpreadElement).expression).nodes) {
        const spread = valueItems(host, arm);
        if (!spread) return undefined;
        items.push(...spread);
      }
    }
    return items;
  }
  if (node.kind === k.CallExpression) {
    const call = node as Ast.CallExpression;
    const callee = host.skipOuter(call.expression);
    const method = callee.kind === k.PropertyAccessExpression ? host.nameOfProperty((callee as Ast.PropertyAccessExpression).name) : undefined;
    // Some of the items, or the items in another order: those of the list it is called on.
    if (method && ['filter', 'slice', 'toSorted', 'toReversed', 'sort', 'reverse'].includes(method)) {
      const receiver = (callee as Ast.PropertyAccessExpression).expression;
      const base = dataBase(host, receiver);
      return base.kind === k.PropertyAccessExpression || base.kind === k.Identifier ? [value] : valueItems(host, receiver);
    }
    if (method === 'map' || method === 'flatMap') {
      const fn = call.arguments[0] && host.skipOuter(call.arguments[0]);
      if (!fn || (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression)) return undefined;
      const returned = returnedExpressions(host, fn as Ast.ArrowFunction);
      if (!returned?.length) return undefined;
      if (method === 'map') return returned;
      const items: Ast.Node[] = [];
      for (const each of returned) {
        const arms = alternatives(host, each);
        // (`flatMap` keeps a null: an item that may be nothing, said as one of `map` is.)
        const nothing = arms.empty ? nothingIn(host, each) : undefined;
        if (nothing) items.push(nothing);
        for (const arm of nothing === each ? [] : arms.nodes) {
          const inner = host.skipOuter(arm).kind === k.ArrayLiteralExpression ? valueItems(host, arm) : [arm];
          if (!inner) return undefined;
          items.push(...inner);
        }
      }
      return items;
    }
  }
  // Query data (the list on screen, or a copy of some of it).
  const base = dataBase(host, node);
  return base.kind === k.PropertyAccessExpression || base.kind === k.Identifier ? [value] : undefined;
}

/** Where a value may be nothing: the `null` of `on ? {...} : null`, else the whole of it (`on && {...}`). */
function nothingIn(host: OptimisticHost, value: Ast.Node): Ast.Node {
  const node = host.skipOuter(value);
  if (node.kind !== host.kind.ConditionalExpression) return value;
  const { whenTrue, whenFalse } = node as Ast.ConditionalExpression;
  return nothingIn(host, alternatives(host, whenTrue).empty ? whenTrue : whenFalse);
}

/** The fields of an object literal in a value, by name; a spread or computed name is reported. */
function valueProperties(host: OptimisticHost, node: Ast.ObjectLiteralExpression, where: string): Map<string, { property: Ast.Node; value: Ast.Node }> | undefined {
  const k = host.kind;
  const written = new Map<string, { property: Ast.Node; value: Ast.Node }>();
  let ok = true;
  for (const property of node.properties) {
    if (property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment) {
      const name = host.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name !== undefined) {
        written.set(name, { property, value: property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name });
        continue;
      }
    }
    ok = false;
    host.report(codes.optimisticLiteral, property,
      property.kind === k.SpreadAssignment
        ? `Write the fields of ${where} one by one instead of spreading "${host.text((property as Ast.SpreadAssignment).expression)}", like ` +
          '{ content: g.content, viewerHasReacted: true }: the compiler checks each field against what the queries read there, and a ' +
          'spread hides which ones it writes.'
        : `Write each field of ${where} as "name: value": the compiler checks every field written in an optimistic value, so it has to see its name.`, 'spread');
  }
  return ok ? written : undefined;
}

/** The type an object literal in a value is: its own where `type` is one, else the `__typename` it writes as a string literal. */
function valueType(host: OptimisticHost, written: ReadonlyMap<string, { property: Ast.Node; value: Ast.Node }>, node: Ast.Node, type: string, where: string): string | undefined {
  const k = host.kind;
  const possible = host.schema.possibleTypes(type);
  if (!host.schema.isAbstract(type)) return type;
  const typename = written.get('__typename');
  const given = typename && host.skipOuter(typename.value);
  const name = given && (given.kind === k.StringLiteral || given.kind === k.NoSubstitutionTemplateLiteral) ? (given as Ast.StringLiteral).text : undefined;
  if (name !== undefined && possible.includes(name)) return name;
  host.report(codes.optimisticTypename, typename?.value ?? node,
    `${where} is a ${type}, which can be ${possible.join(' or ')}: write which one this object is as a string literal, ` +
    `{ __typename: '${possible[0] ?? type}', ... }, so the compiler checks its fields and each query shows it as that type.`, typename ? 'literal' : 'missing');
  return undefined;
}

/**
 * An object written whole in a value (an item of a list, what a field with arguments is): each
 * field is selected, and the object is checked once linked against what the queries read there.
 * Its fields may be values themselves: lists and objects written whole, fields with arguments.
 */
function valueObject(
  host: ListOptionsHost,
  value: Ast.Node,
  type: string,
  targets: readonly SelectionSet[],
  where: string,
  check: { values: WrittenObject[]; data: { text: string; sources: Lazy<readonly DataSource[]> }[]; plain: ValuePlain[] },
): WrittenObject | undefined {
  const k = host.kind;
  const node = host.skipOuter(value) as Ast.ObjectLiteralExpression;
  const written = valueProperties(host, node, where);
  if (!written) return undefined;
  const concrete = valueType(host, written, node, type, where);
  if (concrete === undefined) return undefined;
  // The type of an item only the compiler knows: the runtime builds it to what a query selects, `__typename` too.
  if (!written.has('__typename')) host.edit(host.start(node) + 1, host.start(node) + 1, ` __typename: ${JSON.stringify(concrete)},`);
  const sets = targets.map((target) => (target.type === concrete ? target : inlineSet(target, concrete)));
  const fields = new Map<string, readonly WrittenObject[]>();
  const data = new Map<string, { text: string; sources: Lazy<readonly DataSource[]> }[]>();
  let ok = true;
  for (const [name, entry] of written) {
    if (name === '__typename') continue;
    const definition = host.schema.field(concrete, name);
    if (!definition) {
      ok = false;
      host.report(codes.optimisticTarget, entry.property, `${concrete} has no field "${name}"${host.schema.nearestField([concrete], name)}, so ${where} cannot have one.`, 'field');
      continue;
    }
    const named = getNamedType(definition.type);
    const composite = isCompositeType(named);
    const list = isListType(getNullableType(definition.type));
    const args = definition.args.length > 0;
    const below: SelectionSet[] = [];
    for (const set of sets) {
      let selected = set.fields.get(name);
      if (!selected) set.fields.set(name, (selected = { key: name, name, args: [], set: composite ? createSelectionSet(named.name) : undefined, cond: null, note: 'in an optimistic value' }));
      if (args || (composite && list)) selected.whole = true;
      if (selected.set) below.push(selected.set);
    }
    let values: Ast.Node[] = [entry.value];
    const given = host.skipOuter(entry.value);
    if (given.kind === k.ArrowFunction || given.kind === k.FunctionExpression) {
      const returned = args ? returnedExpressions(host, given as Ast.ArrowFunction) : undefined;
      if (!returned?.length) {
        ok = false;
        host.report(codes.optimisticLiteral, entry.value,
          args
            ? `Write the function for "${name}" in ${where} so the compiler sees what it returns: an expression body, (args) => ({ ... }).`
            : `"${name}" takes no arguments, so ${where}.${name} is one value, not a function: write the value itself.`, args ? 'literal' : 'nested-literal');
        continue;
      }
      values = returned;
    } else if (args) {
      check.plain.push({ owners: [concrete], field: name, start: host.start(entry.property), end: entry.property.end });
    }
    if (!composite) {
      fields.set(name, []);
      continue;
    }
    const out: WrittenObject[] = [];
    for (const each of values) {
      for (const arm of alternatives(host, each).nodes) {
        const items = list ? valueItems(host, arm) : [arm];
        if (!items) {
          ok = false;
          host.report(codes.optimisticList, arm,
            `Write "${name}" in ${where} as a list the compiler can see the items of: [] for none, a list literal of objects, or ` +
            `xs.map((x) => ({ ... })), not "${host.text(arm)}": each item is checked against what the queries read of it.`, 'whole');
          continue;
        }
        for (const item of items) {
          for (const one of alternatives(host, item).nodes) {
            if (host.skipOuter(one).kind === k.ObjectLiteralExpression) {
              const nested = valueObject(host, one, named.name, below, `${where}.${name}`, check);
              if (nested) out.push(nested);
              else ok = false;
            } else {
              data.set(name, [...data.get(name) ?? [], { text: host.text(one), sources: host.dataSources(dataBase(host, one)) }]);
            }
          }
        }
      }
    }
    fields.set(name, out);
  }
  return ok ? { type: concrete, start: host.start(node), end: node.end, fields, ...(data.size ? { data } : {}) } : undefined;
}

/**
 * An object of a type without key fields under an object with them, patched: its written fields
 * replace what each query shows there, and the rest stays. Its fields may be values themselves
 * (lists written whole, fields with arguments, objects patched) or objects with key fields, which
 * are found on screen like any other.
 */
function partObject(
  host: ListOptionsHost,
  value: Ast.Node,
  type: string,
  targets: readonly SelectionSet[],
  where: string,
  check: { values: WrittenObject[]; data: { text: string; sources: Lazy<readonly DataSource[]> }[]; plain: ValuePlain[] },
  perSet = false,
): OptimisticValue | undefined {
  const node = host.skipOuter(value) as Ast.ObjectLiteralExpression;
  const written = valueProperties(host, node, where);
  if (!written) return undefined;
  const concrete = valueType(host, written, node, type, where);
  if (concrete === undefined) return undefined;
  const sets = targets.map((target) => (target.type === concrete ? target : inlineSet(target, concrete)));
  const out: OptimisticValue = {};
  let ok = true;
  for (const [name, entry] of written) {
    if (name === '__typename') continue;
    const definition = host.schema.field(concrete, name);
    if (!definition) {
      ok = false;
      host.report(codes.optimisticTarget, entry.property, `${concrete} has no field "${name}"${host.schema.nearestField([concrete], name)}, so ${where} cannot have one.`, 'field');
      continue;
    }
    const named = getNamedType(definition.type);
    const composite = isCompositeType(named);
    const owners = sets.map((set) => ({ owner: concrete, definition, set }));
    if (definition.args.length ? !composite || keylessType(host, named.name) : composite && keylessType(host, named.name)) {
      // The check of what a list or a field with arguments has is its own, by the field's path.
      const nested = valueField(host, entry, name, owners, where);
      if (nested) (out.values ??= {})[name] = nested;
      else ok = false;
      continue;
    }
    if (definition.args.length || (composite && isListType(getNullableType(definition.type)))) {
      ok = false;
      host.report(codes.optimisticList, entry.property,
        `"${name}" of ${concrete} in ${where} ${definition.args.length ? 'takes arguments and ' : 'is a list of objects that '}` +
        `returns ${named.name}, which has key fields: write the ${named.name} objects where the result returns them, or leave "${name}" ` +
        'out: it shows the new value when the mutation returns.', 'field');
      continue;
    }
    if (perSet && composite) {
      // Below a field with arguments, written per set of them: an object with key fields is not found on screen there.
      ok = false;
      host.report(codes.optimisticList, entry.property,
        `"${name}" of ${concrete} in ${where} returns ${named.name}, which has key fields, below a field read with arguments: ` +
        `write the ${named.name} object where the result returns it, or leave "${name}" out: it shows the new value when the mutation returns.`, 'field');
      continue;
    }
    for (const set of sets) {
      if (!set.fields.has(name)) set.fields.set(name, { key: name, name, args: [], set: composite ? createSelectionSet(named.name) : undefined, cond: null, note: 'in an optimistic value' });
    }
    if (!composite || !alternatives(host, entry.value).nodes.length) continue;
    // An object with key fields: found on screen like any other.
    for (const set of sets) {
      const nested = objectShape(host, entry.value, named.name, set.fields.get(name)!.set!, `${where}.${name}`, false, true);
      if (nested) (out.fields ??= {})[name] = nested;
      else ok = false;
    }
  }
  return ok ? out : undefined;
}
