/**
 * The syntax of an expression, form by form: names, members, calls, choices, casts, awaited and assigned values.
 */
import { type Value } from '../analysis-types.ts';
import { CYCLE, EMPTY, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { keyOf } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { declarationOf, nameNodeOf, symbolAt, typeAt } from '../checker-access.ts';
import { foreignComputedValue, liveValue, looksLive, signalSites } from '../queries-as-signals.ts';
import { resolveDeclaration } from '../returns/settled-bindings.ts';
import { resolveMember } from './object-members.ts';
import { keysOf, keysRead, unionValues } from './read-keys.ts';
import { isListValue, namedClass } from './member-types.ts';
import { mergeValues, resolve, union } from './traced-values.ts';
import { heldTypenames, libraryResult } from './loose-values.ts';
import { compatible, placedObject } from './lost-reads.ts';
import { skipOuter, textOf } from '../syntax-helpers.ts';
import { typeHolds } from '../returns/summaries.ts';
import { constraintOf, withoutNullish } from '../callbacks/expected-types.ts';
import { resolveCall } from './resolved-calls.ts';
import { resolveTagged } from '../returns/returned-values.ts';
import { outOfSight } from '../writes/opaque-calls.ts';
import { isContainer, isEmptyContainer } from '../bindings/container-puts.ts';
import { fillsOf } from '../bindings/list-fills.ts';
import { erasure } from '../positions/flow-positions.ts';
import { primitiveType } from '../module/captures.ts';
import { resolveObjectLiteral } from './written-objects.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { isConstName } from '../bindings/assignments.ts';

export function resolveUncached(mod: ModuleAnalysis, node: Ast.Node): Value {
  const k = mod.kind;
  switch (node.kind) {
    case k.Identifier: {
      const declaration = declarationOf(mod, node);
      if (!declaration) return EMPTY;
      // A live query, in this module or another: its data is read through fragments of this module.
      if (looksLive(mod, declaration) && signalSites(mod).get(keyOf(node))?.live) return liveValue(mod, node);
      // A module-level alias of a live query or its signal, of another module.
      const alias = signalSites(mod).get(keyOf(node));
      if (alias?.live && alias.path) return alias.path.reduce((value, member) => value.lazy?.get(member)?.() ?? EMPTY, liveValue(mod, node));
      if (declaration.getSourceFile().fileName !== mod.file) return foreignComputedValue(mod, node) ?? EMPTY;
      return resolveDeclaration(mod, declaration);
    }
    case k.PropertyAccessExpression: {
      const access = node as Ast.PropertyAccessExpression;
      // A live query or a computed signal of another module, as a member of a namespace import.
      const site = access.name.kind === k.Identifier ? signalSites(mod).get(keyOf(access.name)) : undefined;
      if (site) return site.live ? liveValue(mod, access.name) : (foreignComputedValue(mod, access.name) ?? EMPTY);
      return resolveMember(mod, access, access.expression, access.name.text);
    }
    case k.ElementAccessExpression: {
      const access = node as Ast.ElementAccessExpression;
      if (mod.facts.direct(typeAt(mod, access.expression)).length) {
        const keys = keysRead(mod, access.argumentExpression, access);
        return keys ? unionValues(mod, keys.map((key) => resolveMember(mod, access, access.expression, key))) : EMPTY;
      }
      if (!isListValue(mod, access.expression)) {
        // `({ ...todo })[key]`, `holder['todo']`: the member, or each member the key can name.
        const keys = keysOf(mod, access.argumentExpression, access, false);
        if (keys) return mergeValues(mod, keys.map((key) => resolveMember(mod, access, access.expression, key)));
        const base = resolve(mod, access.expression);
        if (base.members || base.lazy) {
          // (Beside those written by name, data put in under a key, `by[todo.id] = todo`, also a copy, `{ ...todo, text }`,
          // whose own members are the item's, not the record's.)
          const held = base.targets.length ? heldTypenames(mod, typeAt(mod, access)) : [];
          return mergeValues(mod, [
            ...(held.length && compatible(mod, base.targets, held).length ? [base] : []),
            ...[...(base.members?.values() ?? [])].map((nodes) => union(mod, nodes)),
            ...[...(base.lazy?.values() ?? []), ...(base.computed ?? []).map((member) => member.get)].map((member) => member()),
          ]);
        }
        // Schema data typed so that any key may be read (`(todo as unknown as Record<string, User>)[key]`): what the
        // access is typed to hold is no type of the data, so it is a field of it, but which one the key does not say.
        // (A record of lists, `rec[key]` of `Record<string, Todo[]>`, holds the data's own types: its items.)
        if (base.targets.length && !base.page && !base.feed && base !== CYCLE) {
          const held = heldTypenames(mod, typeAt(mod, access));
          if (held.length && !compatible(mod, base.targets, held).length) {
            return { targets: EMPTY.targets, why: `"${textOf(mod, access)}" reads a property of schema data by "${textOf(mod, access.argumentExpression)}": the key does not name the property the compiler should follow` };
          }
          // The data cast to a type that holds none of it (`(todo as unknown as Record<string, unknown>)[key]`): a field of
          // it, by a key the compiler cannot tell (TACTIQL1013), not the data itself.
          if (!held.length && !typeHolds(mod, withoutNullish(mod, typeAt(mod, access))) && castFromData(mod, access.expression)) {
            keysOf(mod, access.argumentExpression, access);
            return { targets: EMPTY.targets, why: REPORTED };
          }
        }
      }
      // Indexing into a list keeps reading from the same selection.
      const list = resolve(mod, access.expression);
      // (Read while what is put into it is resolved: `rec[key] = [...(rec[key] ?? []), todo]`.)
      if (list.page || list === CYCLE) return list;
      // A feed in a list or tuple (`[feed, remove]`): each element may be it.
      if (list.feed || list.lazy?.has('pages')) return list;
      // An item of a list the function is given (`b[index]` of `b: readonly B[]`): what the caller passes for it.
      if (list.param && !list.targets.length && !list.members && !list.lazy) return { targets: EMPTY.targets, param: list.param };
      return list.targets.length || !list.why ? { targets: list.targets } : { targets: EMPTY.targets, why: list.why, lost: list.lost };
    }
    case k.CallExpression:
      return resolveCall(mod, node as Ast.CallExpression);
    case k.TaggedTemplateExpression:
      return resolveTagged(mod, node as Ast.TaggedTemplateExpression);
    case k.NewExpression: {
      // A built-in container (`new Map(entries)`, `new Set(list)`) holds what it is given.
      const construct = node as Ast.NewExpression;
      let symbol = symbolAt(mod, nameNodeOf(mod, construct.expression) ?? construct.expression);
      // (A class imported by name, `new Fuse(rows)`: where it is declared, not the import.)
      if (symbol && symbol.flags & mod.host.backend.sync.SymbolFlags.Alias) symbol = mod.facts.aliased(symbol);
      // (A class under another name in a `const`, `const B = Bag`, `const { Bag } = await import('qalib')`: the class it
      // names, as written. Not one of several, `flag ? Bag : Mine`, nor what an annotation says, `const B: typeof Bag = Mine`.)
      symbol = namedClass(mod, construct.expression, symbol);
      const declarations = symbol?.declarations ?? [];
      if (!outOfSight(mod, declarations)) return EMPTY;
      // A copy of a collection made empty here that nothing is put into or handed on from (`new Map(empty)`): empty too.
      // (What is put into the copy itself is the copy's: see `fillsOf`.)
      const copied = isContainer(mod, construct) && construct.arguments?.length === 1 ? skipOuter(mod, construct.arguments[0]!) : undefined;
      const held = copied?.kind === k.Identifier ? declarationOf(mod, copied) : undefined;
      if (held?.kind === k.VariableDeclaration && held.getSourceFile().fileName === mod.file && (held as Ast.VariableDeclaration).name.kind === k.Identifier &&
          (held as Ast.VariableDeclaration).initializer && isEmptyContainer(mod, skipOuter(mod, (held as Ast.VariableDeclaration).initializer!)) &&
          fillsOf(mod, (held as Ast.VariableDeclaration).name as Ast.Identifier, textOf(mod, copied!), undefined, true) === undefined) return EMPTY;
      return libraryResult(mod, construct, undefined);
    }
    case k.AsExpression:
    case k.TypeAssertionExpression: {
      const erased = erasure(mod, node);
      if (erased) return { targets: EMPTY.targets, why: erased };
      return resolve(mod, (node as Ast.AsExpression).expression);
    }
    case k.ParenthesizedExpression:
    case k.NonNullExpression:
    case k.SatisfiesExpression:
    case k.AwaitExpression:
    case k.SpreadElement:
      return resolve(mod, (node as Ast.ParenthesizedExpression).expression);
    case k.ConditionalExpression: {
      const conditional = node as Ast.ConditionalExpression;
      return union(mod, [conditional.whenTrue, conditional.whenFalse], true);
    }
    case k.BinaryExpression: {
      const binary = node as Ast.BinaryExpression;
      switch (binary.operatorToken.kind) {
        case k.AmpersandAmpersandToken:
        {
          // `viewer && { viewer }`: an object is never falsy, so the value is the right side (or a missing left one).
          // Of a chain (`arg.on && todo && { todo }`), each operand that may be falsy.
          const falsy = falsyOperands(mod, binary.left);
          return falsy.length ? union(mod, [...falsy, binary.right]) : resolve(mod, binary.right);
        }
        case k.QuestionQuestionToken:
        case k.BarBarToken:
        case k.QuestionQuestionEqualsToken:
        case k.BarBarEqualsToken:
        case k.AmpersandAmpersandEqualsToken:
          return union(mod, [binary.left, binary.right]);
        case k.CommaToken:
        case k.EqualsToken:
          return resolve(mod, binary.right);
      }
      return EMPTY;
    }
    case k.ArrayLiteralExpression: {
      const elements = (node as Ast.ArrayLiteralExpression).elements;
      // (A string or a number in it holds no data: `[item.id, item]` is what `item` is.)
      const data = (element: Ast.Node) => element.kind === k.SpreadElement || !primitiveType(mod, constraintOf(mod, typeAt(mod, element)));
      const items = union(mod, elements.filter(data));
      // A list of objects the code makes (`[{ open, closed }]`): each item has their members, as for `todos.map((todo) => ({ todo }))`.
      // (An element may be a `const` of this module that holds one and is only placed, `[open, closed]`: see `placedObject`.)
      const made = elements.length > 0 && elements.every((element) => skipOuter(mod, element).kind === k.ObjectLiteralExpression || placedObject(mod, element));
      if (made && (items.members || items.lazy) && !items.targets.length) return { ...items, page: true };
      // A tuple of what a function is given (`[item, b[index]!]` in `zip<A, B>(a, b)`): one value holds one parameter, so
      // each position is kept as a member of its own, which callers read by position (`([todo, author]) => ...`).
      if (elements.length > 1 && elements.every((element) => element.kind !== k.SpreadElement) &&
          mod.checker.isTupleType(withoutNullish(mod, typeAt(mod, node))) && elements.filter((element) => data(element) && resolve(mod, element).param).length > 1) {
        return { targets: items.targets, members: new Map(elements.map((element, index) => [String(index), [element]])) };
      }
      return items;
    }
    case k.ObjectLiteralExpression:
      return resolveObjectLiteral(mod, node as Ast.ObjectLiteralExpression);
  }
  return EMPTY;
}

/** The operands of `a && b && …` whose value may be the chain's when it is falsy: not those that are never falsy. */
function falsyOperands(mod: ModuleAnalysis, node: Ast.Node): Ast.Node[] {
  const inner = skipOuter(mod, node);
  if (inner.kind === mod.kind.BinaryExpression && (inner as Ast.BinaryExpression).operatorToken.kind === mod.kind.AmpersandAmpersandToken) {
    return [...falsyOperands(mod, (inner as Ast.BinaryExpression).left), ...falsyOperands(mod, (inner as Ast.BinaryExpression).right)];
  }
  // (A string, number or boolean that is falsy holds no data either: `on` of `on && { todo }`.)
  return neverFalsy(mod, node) || primitiveType(mod, withoutNullish(mod, typeAt(mod, node))) ? [] : [node];
}

/** Whether a value is an object (or function) whenever it is not `null` or `undefined`: then it is never falsy. */
function neverFalsy(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const type = withoutNullish(mod, typeAt(mod, node));
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  return members.length > 0 && members.every((member) => !!(member.flags & (TypeFlags.Object | TypeFlags.NonPrimitive)));
}

/**
 * Whether an expression is schema data cast through another type (`todo as unknown as Record<string, unknown>`), or a
 * `const` of this module that holds one: what a key reads of it is a field of the data.
 */
export function castFromData(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): boolean {
  const k = mod.kind;
  let node = expression;
  let casts = 0;
  for (;;) {
    if (node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression) node = (node as Ast.ParenthesizedExpression).expression;
    else if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) {
      casts++;
      node = (node as Ast.AsExpression).expression;
    } else break;
  }
  // (Cast once, `todo as Record<string, unknown>`, the data is handed to that type where it is cast: see `sink`.)
  if (casts) return casts > 1 && carriedAt(mod, node).length > 0;
  if (node.kind !== k.Identifier || depth > 2) return false;
  const declaration = declarationOf(mod, node);
  if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== mod.sourceFile || !isConstName(mod, (declaration as Ast.VariableDeclaration).name) ||
      (declaration as Ast.VariableDeclaration).type) return false;
  const initializer = (declaration as Ast.VariableDeclaration).initializer;
  return !!initializer && castFromData(mod, initializer, depth + 1);
}

