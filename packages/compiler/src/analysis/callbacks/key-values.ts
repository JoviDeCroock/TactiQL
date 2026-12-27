/**
 * What `libraryKeys` cannot read as written in a call: a function the call hands the data's items to (`untied`), followed
 * through the library's types, and a value the walk cannot open, read by its type against the declared one (`typed`).
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { KeyCall } from './key-call.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { genericElement, genericMember, listItemTypes, typeMentions, unionMembers } from '../packages/row-types.ts';
import { heldTypenames } from '../resolution/loose-values.ts';
import { withoutNullish } from './expected-types.ts';
import { typeAt } from '../checker-access.ts';
import { handlerType, plainKeyList, plainKeyType } from '../packages/key-lists.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { shortText } from '../provenance.ts';
import { isFunctionLiteral, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { keyExample, selectPath } from '../packages/unnamed-fields.ts';
import { usesOf } from '../argument-sites.ts';
import { isConstName } from '../bindings/assignments.ts';
import { handedBackToPackage } from './passed-through.ts';
import { callbackOf } from '../owners/callbacks-given.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { carriesString } from '../packages/row-functions.ts';
import { keyPosition } from '../packages/keyed-callbacks.ts';

export function mentionsTied(mod: ModuleAnalysis, c: KeyCall, type: Sync.Type): boolean {
  const key = `${type.id}:${c.tied.size}`;
  let found = c.mentions.get(key);
  if (found === undefined) {
    const mentioned = (each: Sync.Type) => [...c.tied].some((parameter) => typeMentions(mod, each, parameter, 0));
    // (Also a function typed in place, `on?: (record: T) => void`, which `typeMentions` does not open.)
    found = mentioned(type) || unionMembers(mod, [type]).some((member) => !!(member.flags & mod.host.backend.sync.TypeFlags.Object) && mod.facts.callSignaturesOf(member).some((signature) =>
      signature.parameters.some((_, index) => mentioned(mod.facts.parameterType(signature, index))) || mentioned(mod.checker.getReturnTypeOfSignature(signature))));
    c.mentions.set(key, found);
  }
  return found;
}

// A library's type made of the interfaces of its features (`Row_Core<TFeatures, TData> & Row_RowSorting<...>`, TanStack
// Table 9): what each holds.
function heldInFeatures(mod: ModuleAnalysis, type: Sync.Type): readonly string[] {
  return type.flags & mod.host.backend.sync.TypeFlags.Intersection
    ? [...new Set((type as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => heldTypenames(mod, member)))]
    : heldTypenames(mod, type);
}

/** Whether the library may call `fn`, given where it declares `declaredTypes`, with the items: by `fn`'s parameters, or the library's. */
function takesItems(mod: ModuleAnalysis, c: KeyCall, fn: FnNode, declaredTypes: readonly Sync.Type[]): boolean {
  return fn.parameters.some((parameter) => heldInFeatures(mod, withoutNullish(mod, typeAt(mod, parameter.name))).some((typename) => c.typenames.includes(typename))) ||
    declaredTypes.some((declaredType) => mod.facts.callSignaturesOf(withoutNullish(mod, declaredType)).some((signature) =>
      signature.parameters.some((_, index) => [...c.tied].some((parameter) => typeMentions(mod, mod.facts.parameterType(signature, index), parameter, 0)))));
}

/** As `takesItems`, or given where the library types it any. */
export function callsRows(mod: ModuleAnalysis, c: KeyCall, fn: FnNode, declaredTypes: readonly Sync.Type[]): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  return fn.parameters.length > 0 && (takesItems(mod, c, fn, declaredTypes) ||
    (declaredTypes.length > 0 && declaredTypes.every((each) => withoutNullish(mod, each).flags & (TypeFlags.Any | TypeFlags.Unknown))));
}

/**
 * A function the same call hands the data's items to, directly or inside the library's own types (`accessorFn: (row:
 * TData) => ...`, a column's `cell: (info) => info.row.original.text`, a comparator's `(a, b) => a.original.done`): what
 * it reads of an item is the data's, a path of fields each. A parameter is followed by its type, through the library's
 * members, methods and lists (`info.row.original`, `info.cell.getContext().row`, `info.rows[0].original`), into the
 * consts the function keeps it in and the functions written inside it. Where an item, or a value that holds one, goes
 * anywhere else (handed on, kept whole, read by a computed key, a method of a list of objects), it is not followed
 * from here: TACTIQL1001, with plain rows. Every read of an item either selects a field or is said.
 */
export function keysUntied(mod: ModuleAnalysis, c: KeyCall, fn: FnNode, declaredTypes: readonly Sync.Type[], written: Ast.Node = fn): void {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  // A function beside the data, by name too (`cellRenderer: TextCell`): followed or said here, so not the fallback's.
  // (Not a handler: see `handlerType`.)
  if (!handlerType(mod, declaredTypes)) c.followedFunction = true;
  const typeOf = (at: Ast.Node) => withoutNullish(mod, typeAt(mod, at));
  const isItem = (at: Ast.Node) => mod.facts.direct(typeOf(at)).some((typename) => c.typenames.includes(typename));
  const holdsData = (at: Ast.Node) => heldInFeatures(mod, typeOf(at)).length > 0;
  const takesData = takesItems(mod, c, fn, declaredTypes);
  // A callback the analysis follows already (given what is passed beside the list that holds it), or says it cannot.
  // Once for each call it is handed to: a const of columns two tables share is read for the rows of each.
  const once = `untied:${keyOf(c.node)}:${keyOf(fn)}`;
  // Given where the library types it `any` (AG Grid's `cellRenderer`), with parameters whose own types do not carry the
  // items (`(p: any) => p.data.done`): the library may call it with the rows, and nothing says what it reads of them.
  // A function of another module's list (`importedRegistry`) is followed for what it selects; what it reads that is not
  // followed is said once, TACTIQL1055 at the name that hands the list here (a report at the function's own nodes would
  // be placed in this module's text), unless an error stands there already (`registryHandedOut`'s).
  const foreign = written.getSourceFile().fileName !== mod.file;
  const sayForeign = (why: string) => {
    const at = c.entered;
    const key = `foreign:${keyOf(c.node)}:${at ? keyOf(at) : ''}`;
    if (!at || mod.reportedKeys.has(key)) return;
    mod.reportedKeys.add(key);
    const start = at.getStart(mod.sourceFile);
    if (mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start === start && diagnostic.end === at.end)) return;
    const property = fn.parent?.kind === k.PropertyAssignment ? nameOfProperty(mod, (fn.parent as Ast.PropertyAssignment).name) : undefined;
    const holder = shortText(mod, c.call ? (c.node as Ast.CallExpression).expression : (c.node as Ast.JsxOpeningLikeElement).tagName);
    reportAt(mod, 'error', codes.callbackUnbound, at,
      `"${shortText(mod, at)}" is a list of another module handed to "${holder}" with the rows of "${c.rowsText}", and ` +
        `its function "${shortText(mod, fn)}"${property === undefined ? '' : ` (${property})`} ${why}, so what it reads of them would ` +
        'not be fetched. Write the list in this module, where what its functions read is followed, or hand the library plain rows of the fields it needs.',
      { recipe: 'const-written-list' });
  };
  if (!takesData && foreign && fn.parameters.length && declaredTypes.length &&
    declaredTypes.every((each) => withoutNullish(mod, each).flags & (TypeFlags.Any | TypeFlags.Unknown))) {
    sayForeign('is typed any by the library, and its parameters do not say it gets the rows');
    return;
  }
  if (!takesData && !foreign && fn.parameters.length && declaredTypes.length && !mod.reportedKeys.has(once) &&
    declaredTypes.every((each) => withoutNullish(mod, each).flags & (TypeFlags.Any | TypeFlags.Unknown))) {
    mod.reportedKeys.add(once);
    const holder = shortText(mod, c.call ? (c.node as Ast.CallExpression).expression : (c.node as Ast.JsxOpeningLikeElement).tagName);
    // Said where it is given (`cellRenderer: PlainCell`), naming the member it is given as.
    const property = written.parent?.kind === k.PropertyAssignment || written.parent?.kind === k.ShorthandPropertyAssignment
      ? nameOfProperty(mod, (written.parent as Ast.PropertyAssignment).name) : undefined;
    const where = property === undefined ? `where "${holder}" types it any` : `as "${property}", which "${holder}" types any`;
    reportAt(mod, 'error', codes.libraryAny, written,
      `"${shortText(mod, written)}" is given ${where}, beside the rows "${c.rowsText}": the ` +
        'library may call it with them, and its parameters do not say so, so what it reads of them would not be fetched. Type ' +
        `its parameter with the library's type that names ${c.typenames.join(' or ')}, or hand the library plain rows of the fields it needs.`,
      { recipe: 'map-to-fields' });
    return;
  }
  if (!takesData || mod.reportedKeys.has(once)) return;
  mod.reportedKeys.add(once);
  const callee = shortText(mod, c.call ? (c.node as Ast.CallExpression).expression : (c.node as Ast.JsxOpeningLikeElement).tagName);
  const names = (name: Ast.Node, into: Ast.Identifier[]): Ast.Identifier[] => {
    if (name.kind === k.Identifier) into.push(name as Ast.Identifier);
    else if (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) {
      for (const element of (name as Ast.ObjectBindingPattern).elements) {
        const bound = element.kind === k.BindingElement ? (element as Ast.BindingElement).name : undefined;
        if (bound) names(bound, into);
      }
    }
    return into;
  };
  const unfollowed = (at: Ast.Node, item: boolean) => {
    if (foreign) return sayForeign('hands a row on where the compiler does not follow it');
    if (mod.reportedKeys.has(keyOf(at))) return;
    mod.reportedKeys.add(keyOf(at));
    // Said already where it goes (TACTIQL1007 for a function declared without a body): one diagnostic for the one cause.
    const start = at.getStart(mod.sourceFile);
    if (mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start === start && diagnostic.end === at.end)) return;
    const what = item ? `is an item of "${c.rowsText}"` : `holds data of the items of "${c.rowsText}"`;
    reportAt(mod, 'error', codes.untraceable, at,
      `"${textOf(mod, at)}" ${what} that "${callee}" calls "${shortText(mod, fn)}" with, handed on ` +
        'here where the compiler does not follow it, so what is read of it would not be fetched. Read its fields in the function ' +
        `(for example ${item ? textOf(mod, at) : 'row'}.${keyExample(mod, c.typenames).slice(1, -1)}), or give the library plain rows made from the query's data ` +
        '(the guide\'s "Tables" section).',
      { recipe: 'plain-rows' });
  };
  const outerOf = (at: Ast.Node) => {
    let outer = at.parent;
    while (outer && (outer.kind === k.NonNullExpression || outer.kind === k.ParenthesizedExpression)) outer = outer.parent;
    return outer;
  };
  const follow = (name: Ast.Identifier, depth: number): void => {
    if (!holdsData(name)) return;
    for (const use of usesOf(mod, name)) {
      let at: Ast.Node = use;
      // The fields read from an item on, once the chain reaches one (`info.row.original` is one, `.text` its field).
      let read: string[] | undefined = isItem(use) ? [] : undefined;
      let escaped = !read && mod.facts.direct(typeOf(use)).length > 0;
      while (!escaped) {
        const outer = outerOf(at);
        if (!outer) break;
        const receiver = (outer.kind === k.PropertyAccessExpression || outer.kind === k.ElementAccessExpression || outer.kind === k.CallExpression) &&
          same(skipOuter(mod, (outer as Ast.PropertyAccessExpression).expression), skipOuter(mod, at));
        if (!receiver) break;
        if (read) {
          if (outer.kind !== k.PropertyAccessExpression) break;
          const field = (outer as Ast.PropertyAccessExpression).name.text;
          // A member of a value of the data that is no field of it (`.map` of a list of objects): what it reads of them is not followed.
          const owners = mod.facts.direct(typeOf(at));
          if (holdsData(at) && !owners.some((typename) => mod.schema.field(typename, field)) && !(field === 'length' && mod.facts.isList(typeOf(at)))) break;
          read.push(field);
        }
        at = outer;
        if (!read && isItem(at)) read = [];
        else if (!read && mod.facts.direct(typeOf(at)).length) escaped = true;
      }
      if (read?.length) selectPath(mod, c.targets, c.typenames, read, use, callee);
      if (!holdsData(at)) continue;
      // Kept in a const of the function (`const { row } = info`, `const todo = info.row.original`): its names, the same way.
      const outer = outerOf(at);
      if (!escaped && depth < 4 && outer?.kind === k.VariableDeclaration && same(skipOuter(mod, (outer as Ast.VariableDeclaration).initializer!), skipOuter(mod, at)) &&
        isConstName(mod, (outer as Ast.VariableDeclaration).name)) {
        for (const each of names((outer as Ast.VariableDeclaration).name, [])) follow(each, depth + 1);
        continue;
      }
      // Spread back into an element of the package that typed it (`<components.Option {...props}>`): see `handedBackToPackage`.
      if (outer?.kind === k.JsxSpreadAttribute && handedBackToPackage(mod, at, outer.parent.parent as Ast.JsxOpeningLikeElement)) continue;
      unfollowed(at, !!read && !read.length);
    }
  };
  // The function's parameters, and those of the functions written in it (`info.rows.map((row) => row.original.done)`).
  const visit = (each: Ast.Node): void => {
    if (isFunctionLiteral(mod, each) || each.kind === k.FunctionDeclaration || each.kind === k.MethodDeclaration) {
      for (const parameter of (each as FnNode).parameters) for (const name of names(parameter.name, [])) follow(name, 0);
    }
    each.forEachChild(visit);
  };
  // A callback the analysis follows already (given what is passed beside the list that holds it): what it reads is
  // selected there, but items it gives back to the library are rows again (`getSubRows: (row) => row.children`), which
  // the columns read as they read the data's.
  if (callbackOf(mod, fn)) {
    for (const returned of returnsOf(mod, fn)) {
      if (heldInFeatures(mod, typeOf(returned)).some((typename) => c.typenames.includes(typename))) unfollowed(returned, isItem(returned));
    }
    return;
  }
  visit(fn);
}

/**
 * A value the walk cannot open, by its type against the declared one: at a key position, a type of field names
 * (`'text' | 'done'`) names each, and a string (`(string & {}) | keyof Todo`, `string`) is not known here; inside an
 * object or a list, the same at each member the declared type has.
 */
export function keysTyped(mod: ModuleAnalysis, c: KeyCall, valueType: Sync.Type, declaredTypes: readonly Sync.Type[], keyed: boolean, path: readonly string[], value: Ast.Node,
  where: readonly string[], depth: number): void {
  const seen = `${valueType.id}:${declaredTypes.map((each) => each.id).join(',')}:${keyed ? 1 : 0}:${path.join('.')}:${keyOf(value)}`;
  if (c.typedSeen.has(seen)) return;
  c.typedSeen.add(seen);
  // (Nested deeper than is looked into: a string there may be a key. A type that holds itself ends above.)
  if (depth > 16) {
    if (carriesString(mod, valueType, 0) && !c.unknown.some((each) => same(each.value, value))) c.unknown.push({ value, where });
    return;
  }
  const { TypeFlags } = mod.host.backend.sync;
  const members = unionMembers(mod, [valueType]);
  // A string at a key position; an object or a list there (`ColumnDef<TData>`, an alias applied to `T`) is looked into.
  // Inside an object, only a member typed as a key of `T` (TanStack's `accessorKey: (string & {}) | keyof TData`), not
  // one typed by an alias of it (`aggregationFn: AggregationFnOption<TData>`, whose strings name built-in functions).
  if (members.some((member) => member.flags & TypeFlags.StringLike) && (keyed || declaredTypes.some((each) => keyPosition(mod, each, c.tied, 0, where.length > 0)))) {
    if (members.every((member) => member.isStringLiteralType())) {
      for (const member of members) c.addName([...path, (member as Sync.StringLiteralType).value].join('.'));
    } else {
      c.unknown.push({ value, where });
    }
    return;
  }
  // A string inside an object whose type lists paths of the rows' fields among other strings (AG Grid's `field:
  // ColDefField<TData>`, `'text' | 'author.name' | `tags.${number}``): one of them, not known here.
  if (where.length && members.some((member) => member.flags & TypeFlags.StringLike) && !members.every((member) => member.isStringLiteralType()) &&
    members.some((member) => member.isStringLiteralType() && c.fielded((member as Sync.StringLiteralType).value))) {
    c.unknown.push({ value, where });
    return;
  }
  for (const member of members) {
    if (mod.facts.isList(member)) {
      for (const item of listItemTypes(mod, member)) keysTyped(mod, c, item, genericElement(mod, declaredTypes), false, path, value, where, depth + 1);
    } else if (member.flags & (TypeFlags.Object | TypeFlags.Intersection) && !mod.facts.callSignaturesOf(member).length && !mod.facts.direct(member).length) {
      // An object at a position whose type maps over `T` (`filter(todos, shape)`, `shape: { done: boolean }` where lodash
      // takes `PartialShallow<T>`): its keys are fields, as those of an object written there are.
      const keys = !where.length && !declaredTypes.some((each) => mod.facts.callSignaturesOf(withoutNullish(mod, each)).length && !(each.flags & TypeFlags.Union)) &&
        declaredTypes.some((each) => keyPosition(mod, each, c.tied, 0));
      const properties = mod.checker.getPropertiesOfType(member);
      // What each member is, here and where declared, asked for all of them at once: a library's column type has dozens.
      for (const each of [member, ...unionMembers(mod, declaredTypes)]) {
        if (each.flags & (TypeFlags.Object | TypeFlags.Intersection)) mod.facts.prefetchCallbacks(each, properties);
      }
      for (const property of properties) {
        if (keys && c.fielded(property.name)) {
          c.addName([...path, property.name].join('.'));
          continue;
        }
        // (A member whose declared type does not mention the data's type parameter, `style: CSSProperties`, can name no key
        // of it and is called with none of it: not walked.)
        const declaredAll = genericMember(mod, declaredTypes, property.name);
        // A list of plain strings (`fields: string[]`, see `plainList`): the strings its type holds, where each is one
        // (`as const`), else not known here.
        if (declaredAll.length && declaredAll.every((each) => plainKeyList(mod, each)) && !declaredAll.some((each) => keyPosition(mod, each, c.tied, 0))) {
          const held = withoutNullish(mod, mod.facts.propertyType(member, property.name) ?? mod.checker.getTypeOfSymbol(property));
          const items = mod.facts.isList(held) ? unionMembers(mod, listItemTypes(mod, held)) : [];
          if (items.length && items.every((item) => item.isStringLiteralType())) {
            const texts = items.map((item) => (item as Sync.StringLiteralType).value);
            const fields = texts.filter((text) => c.fielded(text));
            if (fields.length) c.plainNamed.add(property.name);
            for (const text of fields) c.addName([...path, text].join('.'));
            if (fields.length < texts.length) c.listOther.push({ name: property.name, declared: declaredAll[0], value, why: 'no-field', whole: false });
          } else c.listOther.push({ name: property.name, declared: declaredAll[0], value, why: 'unknown', whole: true });
          continue;
        }
        // A plain string (`field: string`, see `plainNamed`): the fields a type of them names (`'text' | 'done'`), each
        // selected; any other string is not known here (`options` a parameter, a prop, what a call returns).
        if (declaredAll.length && declaredAll.every((each) => plainKeyType(mod, each)) && !declaredAll.some((each) => keyPosition(mod, each, c.tied, 0))) {
          const held = unionMembers(mod, [withoutNullish(mod, mod.facts.propertyType(member, property.name) ?? mod.checker.getTypeOfSymbol(property))])
            .filter((each) => each.flags & TypeFlags.StringLike);
          if (held.every((each) => each.isStringLiteralType())) {
            for (const each of held) {
              const text = (each as Sync.StringLiteralType).value;
              if (!c.fielded(text)) continue;
              c.plainNamed.add(property.name);
              c.addName([...path, text].join('.'));
            }
          } else {
            const other = { name: property.name, declared: declaredAll[0], value, why: 'unknown', whole: true, single: true, containers: declaredTypes } as const;
            (property.name === 'id' && !declaredTypes.some((each) => mentionsTied(mod, c, each)) ? c.columnIds : c.listOther).push(other);
          }
          continue;
        }
        const declaredMember = declaredAll.filter((each) => mentionsTied(mod, c, each));
        if (!declaredMember.length) {
          // A member the library types `any` or `unknown` (AG Grid's `cellRenderer?: any`) holding what may be a function: the
          // library may call it with the data, and the walk cannot see the one the value holds (said at the value, below).
          if (declaredAll.some((each) => each.flags & (TypeFlags.Any | TypeFlags.Unknown))) {
            const held = mod.facts.propertyType(member, property.name) ?? mod.checker.getTypeOfSymbol(property);
            if (unionMembers(mod, [held]).some((each) => each.flags & TypeFlags.Any || mod.facts.callSignaturesOf(each).length > 0)) {
              c.opaque.push({ value, where: [...where, property.name] });
            }
          }
          continue;
        }
        const memberType = mod.facts.propertyType(member, property.name) ?? mod.checker.getTypeOfSymbol(property);
        // A function there that the library calls with the data (antd's `render: (value, record: RecordType) => ReactNode`):
        // the walk cannot see the one the value holds, so what it reads is not followed (said at the value, below).
        if (mod.facts.callSignaturesOf(withoutNullish(mod, memberType)).length) {
          c.opaque.push({ value, where: [...where, property.name] });
          continue;
        }
        keysTyped(mod, c, memberType, declaredMember, false, path, value, [...where, property.name], depth + 1);
      }
    }
  }
}

