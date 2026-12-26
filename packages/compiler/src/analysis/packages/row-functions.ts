/**
 * Functions and components a package calls with a row: whether they read it, whether it reaches them, and the items of
 * a list handed on.
 */
import type { Ast, Sync } from '../../checker/backend.ts';
import { same } from '../../shared/node-keys.ts';
import { isLanguageLibPath, ROW_MEMBERS, takesAsValue } from '../builtins.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { heldTypenames } from '../resolution/loose-values.ts';
import { isIntrinsicTag } from '../positions/untyped-calls.ts';
import { isFunctionBoundary, isFunctionLiteral, isWrapper, skipOuter } from '../syntax-helpers.ts';
import { quotedText } from './child-elements.ts';
import { packageAt } from '../../project/package-clones.ts';
import { listItemTypes, unionMembers } from './row-types.ts';
import { declarationOf, typeAt } from '../checker-access.ts';
import { calleeTarget } from '../returns/settled-bindings.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { spreadObject, tagComponent } from '../spreads/returned-items.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { shortText } from '../provenance.ts';
import { isConstName } from '../bindings/assignments.ts';

/**
 * For `childProp`: whether a function handed to a library reads into a row: a parameter typed so it may hold one (any,
 * unknown, a type parameter, schema data, or an object with such a member) whose row it reads anything of (`row.x`,
 * `row[key]`, spread, handed to a function other than `String`, `Number` or `Boolean`, destructured). Formatted,
 * compared, returned, rendered in an element of the DOM or put in a template, a row is not read; a member of an object
 * that holds one (`event.index` of `{ data: any; index: number }`) is read only where that member may itself be a row
 * (`event.data.text`). A value that gives the row on (`row ?? {}`, `ok ? row : undefined`, `last = row`, `const x = row`)
 * is followed to what is done with that, a variable to each use of it.
 *
 * Never read into, either: a value that may be a row used only by a member no field of the schema is named by
 * (`v.toFixed(1)`, `v.toLocaleDateString()`), called with nothing but plain values, whose result is not read into in
 * turn; and one handed to a built-in that converts it to a primitive (`new Date(v)`, `Math.round(v)`, `takesAsValue`).
 * On a row such a member is undefined, so no field it has is missed. A field named on it (`new Date(row.createdAt)`), a
 * member that hands the row or its keys back (`ROW_MEMBERS`), a function handed to the member (`v.map((row) =>
 * row.text)`) or a key in brackets read it.
 */
export function functionReadsRow(mod: ModuleAnalysis, fn: Ast.ArrowFunction | Ast.FunctionExpression): boolean {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  const isRow = (type: Sync.Type) => !!(type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) || heldTypenames(mod, type).length > 0;
  const outerOf = (node: Ast.Node): Ast.Node => {
    let outer = node;
    while (outer.parent && isWrapper(mod, outer.parent)) outer = outer.parent;
    return outer;
  };
  // A value that can hold no row and hand none on: a primitive, or an object written in place of them (`{ month: 'short' }`).
  const plain = (argument: Ast.Node): boolean => {
    const node = skipOuter(mod, argument);
    if (node.kind === k.ObjectLiteralExpression) {
      return (node as Ast.ObjectLiteralExpression).properties.every((property) => property.kind === k.PropertyAssignment &&
        plain((property as Ast.PropertyAssignment).initializer));
    }
    const members = unionMembers(mod, [typeAt(mod, node)]);
    return members.length > 0 && members.every((member) => !!(member.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BigIntLike |
      TypeFlags.BooleanLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
  };
  // A built-in of the language that takes what it is handed as a value (`new Date(v)`, `takesAsValue`): its value declared
  // in the language's library (an interface of the app's that adds to `Date` changes nothing of what the call does).
  const valueBuiltin = (callee: Ast.Node): boolean => {
    const target = calleeTarget(mod, callee);
    const declared = target?.symbol?.valueDeclaration;
    if (!target || !declared || !isLanguageLibPath(declared.path)) return false;
    const receiver = target.receiver && skipOuter(mod, target.receiver);
    if (target.receiver && receiver?.kind !== k.Identifier) return false;
    return takesAsValue(receiver ? (receiver as Ast.Identifier).text : undefined, target.text);
  };
  // Whether what is bound to a name that may reach a row is read into anywhere in the function.
  const followed = new Set<number>();
  const readsNamed = (name: Ast.Node, type: Sync.Type): boolean => {
    if (name.kind !== k.Identifier) return true;
    const declared = declarationOf(mod, name);
    // (Of a variable declared outside the function, the uses elsewhere are not seen.)
    if (!declared || declared.getSourceFile() !== mod.sourceFile || declared.pos < fn.pos || declared.end > fn.end) return true;
    if (followed.has(declared.pos)) return false;
    followed.add(declared.pos);
    const symbol = mod.checker.getSymbolAtLocation(name);
    let found = false;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (node.kind === k.ShorthandPropertyAssignment) {
        if (((node as Ast.ShorthandPropertyAssignment).name as Ast.Identifier).text === (name as Ast.Identifier).text) found = true;
        return;
      }
      if (node.kind === k.Identifier && (node as Ast.Identifier).text === (name as Ast.Identifier).text && !(node.parent.kind === k.Parameter ||
          node.parent.kind === k.VariableDeclaration && same((node.parent as Ast.VariableDeclaration).name, node)) && mod.checker.getSymbolAtLocation(node) === symbol) {
        if (reads(node, type)) found = true;
        return;
      }
      node.forEachChild(visit);
    };
    if (fn.body) visit(fn.body);
    return found;
  };
  // Whether a use of a value that may reach a row reads into one.
  const reads = (value: Ast.Node, type: Sync.Type): boolean => {
    const use = outerOf(value);
    const parent = use.parent;
    if (parent.kind === k.BinaryExpression) {
      const { left, right, operatorToken: { kind: operator } } = parent as Ast.BinaryExpression;
      const last = same(right, use);
      if (operator === k.QuestionQuestionToken || operator === k.BarBarToken) return reads(parent, type);
      // (`row && row.text`: left there, it is what comes of it only where it is no row.)
      if (operator === k.AmpersandAmpersandToken || operator === k.CommaToken) return last && reads(parent, type);
      if (operator === k.EqualsToken || operator === k.QuestionQuestionEqualsToken || operator === k.BarBarEqualsToken || operator === k.AmpersandAmpersandEqualsToken) {
        return last && (readsNamed(skipOuter(mod, left), type) || reads(parent, type));
      }
      // (`'text' in row`: a field it lacks is not there.)
      if (operator === k.InKeyword && last) {
        const key = quotedText(mod, skipOuter(mod, left));
        return key === undefined || mod.schema.isFieldName(key);
      }
      return false;
    }
    if (parent.kind === k.ConditionalExpression) return !same((parent as Ast.ConditionalExpression).condition, use) && reads(parent, type);
    if (parent.kind === k.VariableDeclaration) return readsNamed((parent as Ast.VariableDeclaration).name, type);
    if (parent.kind === k.ExpressionStatement) return false;
    if (parent.kind === k.ReturnStatement) {
      let around: Ast.Node = parent;
      while (!isFunctionBoundary(mod, around)) around = around.parent;
      return around !== fn;
    }
    // (Rendered by React: a row there is an error of React's.)
    if (parent.kind === k.JsxExpression && (parent.parent.kind === k.JsxFragment ||
        parent.parent.kind === k.JsxElement && isIntrinsicTag(mod, (parent.parent as Ast.JsxElement).openingElement.tagName))) return false;
    if ((parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) &&
      (parent as Ast.PropertyAccessExpression).expression === use) {
      if (isRow(withoutNullish(mod, type))) {
        if (parent.kind !== k.PropertyAccessExpression) return true;
        const name = (parent as Ast.PropertyAccessExpression).name.text;
        if (mod.schema.isFieldName(name) || ROW_MEMBERS.has(name)) return true;
        // A member no field is named by (`v.toFixed(1)`): undefined on a row, so what it gives is followed instead,
        // itself a value that may be a row, as long as nothing but plain values is handed to it.
        const member = outerOf(parent);
        const call = member.parent;
        const result = call?.kind === k.CallExpression && (call as Ast.CallExpression).expression === member ? call as Ast.CallExpression : undefined;
        if (result && !result.arguments.every(plain)) return true;
        const given = typeAt(mod, result ?? parent);
        return reachesRow(mod, given, 0) && reads(result ?? parent, given);
      }
      const member = typeAt(mod, parent);
      return reachesRow(mod, member, 0) && reads(parent, member);
    }
    if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && (parent as Ast.CallExpression).expression !== use &&
      valueBuiltin((parent as Ast.CallExpression).expression)) return false;
    return !(parent.kind === k.TemplateSpan || parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression ||
      parent.kind === k.TypeOfExpression || parent === fn);
  };
  for (const parameter of fn.parameters) {
    const type = typeAt(mod, parameter.name);
    if (!reachesRow(mod, type, 0)) continue;
    if (readsNamed(parameter.name, type)) return true;
  }
  return false;
}

/**
 * For `childProp`: whether a component of this project handed to a package's element as a prop (`content={<CustomTooltip
 * />}`) may be given a row where it reads. A function whose parameter is destructured where it is declared, with no
 * rest element and no use of `arguments`, can read nothing but the props it names (`{ active, payload }`, defaults or
 * not): those are looked into, also through `memo(...)`, whose function the checker names as the tag's. Anything else,
 * its props whole: a parameter by name (`props`, destructured in the body or not), a function that also takes a `ref`
 * (`forwardRef(...)`), a class, one made by a wrapper of this project (the function it returns takes its props by name).
 */
export function componentReachesRow(mod: ModuleAnalysis, opening: Ast.JsxOpeningLikeElement): boolean {
  const k = mod.kind;
  const props = mod.checker.getContextualType(opening.attributes as unknown as Ast.Expression) ?? typeAt(mod, opening.attributes);
  const fn = tagComponent(mod, opening).fn;
  const pattern = fn?.body && fn.parameters.length === 1 ? fn.parameters[0]!.name : undefined;
  if (pattern?.kind !== k.ObjectBindingPattern) return reachesRow(mod, props, 0);
  const elements = (pattern as Ast.ObjectBindingPattern).elements;
  const names = elements.map((element) => element.dotDotDotToken ? undefined : nameOfProperty(mod, (element.propertyName ?? element.name) as Ast.PropertyName));
  let reads = false;
  const visit = (node: Ast.Node): void => {
    if (reads) return;
    if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'arguments') reads = true;
    else node.forEachChild(visit);
  };
  visit(fn!.body!);
  if (reads || names.some((name) => name === undefined)) return reachesRow(mod, props, 0);
  const own = withoutNullish(mod, props);
  return names.some((name) => {
    const type = mod.facts.propertyType(own, name!);
    return !type || reachesRow(mod, type, 1);
  });
}

/** For `childProp`: whether a value of this type may hold a row (any, unknown, a type parameter, schema data, or such a member). */
export function reachesRow(mod: ModuleAnalysis, type: Sync.Type, depth: number): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) return true;
  if (heldTypenames(mod, type).length) return true;
  if (depth > 4) return false;
  if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => reachesRow(mod, member, depth));
  if (!(type.flags & TypeFlags.Object) || mod.facts.callSignaturesOf(type).length) return false;
  if (mod.facts.isList(type)) return listItemTypes(mod, type).some((item) => reachesRow(mod, item, depth + 1));
  if (mod.checker.getIndexInfosOfType(type).some((info) => reachesRow(mod, info.valueType, depth + 1))) return true;
  return membersOf(mod, type).some((property) => reachesRow(mod, mod.checker.getTypeOfSymbol(property), depth + 1));
}

/**
 * The members of a type that may hold a row: all of them (recharts' `DotItemDotProps` has its `payload` after hundreds of
 * the DOM's attributes), those the DOM's and React's own types declare aside past the first few, which hold none.
 */
function membersOf(mod: ModuleAnalysis, type: Sync.Type): Sync.Symbol[] {
  return mod.checker.getPropertiesOfType(type).filter((property, index) => index < 40 ||
    !property.declarations.length || property.declarations.some((declaration) => !isLanguageLibPath(declaration.path) && packageAt(declaration.path)?.name !== 'react'));
}

/** For `childProp`: whether a value of this type may hold a string (one that could name a field). */
export function carriesString(mod: ModuleAnalysis, type: Sync.Type, depth: number): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  if (type.flags & (TypeFlags.StringLike | TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) return true;
  if (depth > 2) return false;
  if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => carriesString(mod, member, depth + 1));
  if (!(type.flags & TypeFlags.Object) || mod.facts.callSignaturesOf(type).length) return false;
  if (mod.facts.isList(type)) return listItemTypes(mod, type).some((item) => carriesString(mod, item, depth + 1));
  if (mod.checker.getIndexInfosOfType(type).some((info) => carriesString(mod, info.valueType, depth + 1))) return true;
  return membersOf(mod, type).some((property) => carriesString(mod, mod.checker.getTypeOfSymbol(property), depth + 1));
}

/**
 * For `childProp`: whether the props an element takes have `name` from React's DOM attribute types (`HTMLAttributes`,
 * `SVGAttributes`, ... as React declares them, in `@types/react` or a module `react`), also where the element's own
 * interface declares it again (PrimeReact's DataTable declares `className` and extends the input's attributes). Read
 * off the declarations in the program, not a list.
 */
export function domAttribute(mod: ModuleAnalysis, types: readonly Sync.Type[], name: string, depth: number): boolean {
  const k = mod.kind;
  const fromReact = (node: Ast.Node | undefined): boolean => {
    const owner = node?.parent;
    if (owner?.kind !== k.InterfaceDeclaration || !/Attributes$/.test((owner as Ast.InterfaceDeclaration).name.text)) return false;
    if (owner.getSourceFile().fileName.includes('/@types/react/')) return true;
    for (let at: Ast.Node | undefined = owner.parent; at; at = at.parent) {
      if (at.kind === k.ModuleDeclaration && /^["']?react["']?$/i.test(shortText(mod, (at as Ast.ModuleDeclaration).name))) return true;
    }
    return false;
  };
  const members = unionMembers(mod, types).flatMap((member) => member.flags & mod.host.backend.sync.TypeFlags.Intersection
    ? [...(member as Sync.UnionOrIntersectionType).getTypes()] : [member]);
  for (const member of members) {
    const property = mod.checker.getPropertiesOfType(member).find((each) => each.name === name);
    if (!property) continue;
    if (property.declarations.some((declaration) => fromReact(declaration.resolve()))) return true;
    if (depth > 3) continue;
    for (const declaration of member.getSymbol()?.declarations ?? []) {
      const node = declaration.resolve();
      if (node?.kind !== k.InterfaceDeclaration) continue;
      for (const clause of (node as Ast.InterfaceDeclaration).heritageClauses ?? []) {
        for (const base of clause.types) if (domAttribute(mod, [typeAt(mod, base)], name, depth + 1)) return true;
      }
    }
  }
  return false;
}

/**
 * For `childInstancesOf`: the parameter of the `.map` callback a child element's props read (`column` of
 * `columns.map((column) => <Column {...column} />)`), and the items of its list where the compiler reads them: objects
 * written in a list in place, or in a const of this module nothing writes. Undefined when no prop reads such a parameter;
 * `list` undefined when its list is out of sight (imported, a parameter).
 */
export function mappedItems(mod: ModuleAnalysis, values: readonly Ast.Node[]): { parameter: Ast.Node; list?: ReadonlyMap<string, Ast.Node>[] } | undefined {
  const k = mod.kind;
  for (const value of values) {
    let node = skipOuter(mod, value);
    if (node.kind === k.PropertyAccessExpression) node = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
    if (node.kind !== k.Identifier) continue;
    const parameter = declarationOf(mod, node);
    if (parameter?.kind !== k.Parameter) continue;
    const fn = parameter.parent;
    if (!fn || !isFunctionLiteral(mod, fn) || (fn as Ast.ArrowFunction).parameters[0] !== parameter) continue;
    let outer: Ast.Node = fn;
    while (outer.parent && isWrapper(mod, outer.parent)) outer = outer.parent;
    const call = outer.parent;
    if (call?.kind !== k.CallExpression || (call as Ast.CallExpression).arguments[0] !== outer) continue;
    const callee = (call as Ast.CallExpression).expression;
    if (callee.kind !== k.PropertyAccessExpression || (callee as Ast.PropertyAccessExpression).name.text !== 'map') continue;
    let list = skipOuter(mod, (callee as Ast.PropertyAccessExpression).expression);
    if (list.kind === k.Identifier) {
      const declaration = declarationOf(mod, list);
      const held = declaration?.kind === k.VariableDeclaration && declaration.getSourceFile().fileName === mod.file &&
        isConstName(mod, (declaration as Ast.VariableDeclaration).name) && !mod.host.listWriter(declaration as Ast.VariableDeclaration)
        ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (!held) return { parameter };
      list = skipOuter(mod, held);
    }
    if (list.kind !== k.ArrayLiteralExpression) return { parameter };
    const items = (list as Ast.ArrayLiteralExpression).elements.map((element) => spreadObject(mod, element));
    return items.every((item) => !!item) ? { parameter, list: items as ReadonlyMap<string, Ast.Node>[] } : { parameter };
  }
  return undefined;
}

/** For `childInstancesOf`: the member of a `.map` item a prop reads (`bar.dataKey`: `dataKey`). */
export function itemMember(mod: ModuleAnalysis, value: Ast.Node, parameter: Ast.Node): string | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, value);
  if (node.kind !== k.PropertyAccessExpression) return undefined;
  const object = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
  return object.kind === k.Identifier && declarationOf(mod, object) === parameter ? (node as Ast.PropertyAccessExpression).name.text : undefined;
}

