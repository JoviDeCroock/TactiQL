/**
 * Variables and parameters inferred as `any` though they hold schema data.
 */
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import type { GenericFn } from '../generic-effects.ts';
import { letsOut } from '../loose-flows.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { heldTypenames } from '../resolution/loose-values.ts';
import { isDeclarationName } from '../owners/comparators.ts';
import { declarationOf, rootOf, signatureOf, typeAt } from '../checker-access.ts';
import { isFunctionLiteral, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { anyStands } from '../packages/any-places.ts';
import { shortText } from '../provenance.ts';
import { stateHook } from '../returns/settled-bindings.ts';
import { importNote } from '../spreads/handed-functions.ts';
import { fieldsToHand, unseenNote } from '../packages/unnamed-fields.ts';
import { listItemTypes } from '../packages/row-types.ts';
import { isConstName } from '../bindings/assignments.ts';
import { foreignText } from '../places/storage.ts';

/**
 * Whether data handed to a parameter of a function of the project (or a prop, `prop`) typed by plain values (`t: { id:
 * string }`, not loose, holding no schema type) is let out of that type in the body (see `letsOut`).
 */
export function plainLetOut(mod: ModuleAnalysis, fn: FnNode, parameter: Ast.ParameterDeclaration, prop: string | undefined, type: Sync.Type): boolean {
  const k = mod.kind;
  let name: string | undefined;
  if (prop === undefined) name = parameter.name.kind === k.Identifier ? (parameter.name as Ast.Identifier).text : undefined;
  else if (parameter.name.kind === k.ObjectBindingPattern) {
    const element = (parameter.name as Ast.ObjectBindingPattern).elements.find((each) => !each.dotDotDotToken &&
      nameOfProperty(mod, (each.propertyName ?? each.name) as Ast.PropertyName) === prop);
    name = element?.name?.kind === k.Identifier ? (element.name as Ast.Identifier).text : undefined;
  }
  if (name === undefined || !letsOut(fn as GenericFn, name, k)) return false;
  const { TypeFlags } = mod.host.backend.sync;
  return !!(type.flags & TypeFlags.Object) && !mod.facts.isList(type) && !mod.facts.callSignaturesOf(type).length &&
    !mod.facts.direct(type).length && !heldTypenames(mod, type).length && mod.checker.getPropertiesOfType(type).length > 0;
}

/** The first use of `arguments` in a function's own body (not in a function within it that has its own). */
export function argumentsUse(mod: ModuleAnalysis, fn: Ast.FunctionExpression): Ast.Node | undefined {
  const k = mod.kind;
  let found: Ast.Node | undefined;
  const visit = (node: Ast.Node): void => {
    if (found || node.kind === k.FunctionExpression || node.kind === k.FunctionDeclaration || node.kind === k.MethodDeclaration ||
      node.kind === k.GetAccessor || node.kind === k.SetAccessor || node.kind === k.Constructor) return;
    if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'arguments' && !isDeclarationName(mod, node)) found = node;
    else node.forEachChild(visit);
  };
  fn.body?.forEachChild(visit);
  return found;
}

/**
 * Schema data handed to a generic call (a hook, a helper of the project or a package) at a place of a type parameter that
 * the call infers as `any` from another of its arguments, where the call gives back what is put there
 * (`useReducer(reduce, todo)` with `reduce(state: any, ...)`; `apply(todo, (x: any) => x)`): what comes back is typed any,
 * so the fields read from it are not followed (TACTIQL1160), as with `useState<any>(todo)`. Said at the data, naming the
 * parameter typed any that made the call infer it, which is what to change. A place the declaration itself types `any` is
 * not this (TACTIQL1352 for a package, `anyParameter` for the project), nor a call whose result holds no `any`.
 */
export function inferredAny(mod: ModuleAnalysis, call: Ast.CallExpression, holding: (argument: Ast.Node) => Ast.Node | undefined): boolean {
  const k = mod.kind;
  // Only a generic call the checker inferred any for, in a type argument or a list or object it is: what the rest asks of
  // the checker is asked of those alone.
  const signature = signatureOf(mod, call);
  if (signature.target === undefined || mod.checker.isUnknownSignature(signature)) return false;
  if (!call.arguments.some((argument) => mayInferAny(mod, argument))) return false;
  if (!signature.getTypeArguments().some((type) => inferredAnyIn(mod, type))) return false;
  const inputs = call.arguments.flatMap((argument, index) => {
    const input = argument.kind === k.SpreadElement || isFunctionLiteral(mod, skipOuter(mod, argument)) ? undefined : holding(argument);
    return input ? [{ argument, index, input }] : [];
  });
  // A function written in the call (or one of this module named there), which may return schema data: `(x) => x` given `todo`.
  const functions = call.arguments.flatMap((argument, index) => {
    if (argument.kind === k.SpreadElement || inputs.some((each) => each.index === index)) return [];
    const fn = functionGiven(mod, argument);
    return fn ? [{ argument, index, fn }] : [];
  });
  if (!inputs.length && !functions.length) return false;
  const returning = functions.flatMap(({ argument, index, fn }) => {
    // (Data the call hands the function and it hands back, `(x) => x`, is known by its type: asked only of a read of a parameter.)
    const parameters = new Set(fn.parameters.flatMap((parameter) => parameter.name.kind === k.Identifier ? [textOf(mod, parameter.name)] : []));
    const leaves = returnsOf(mod, fn).filter((leaf) => {
      if (carriedAt(mod, leaf).length > 0) return true;
      const inner = skipOuter(mod, leaf);
      if (inner.kind === k.ObjectLiteralExpression || inner.kind === k.ArrayLiteralExpression) return !!dataPart(mod, inner);
      const root = rootOf(mod, leaf);
      return root.kind === k.Identifier && parameters.has(textOf(mod, root)) && [k.Identifier, k.PropertyAccessExpression].includes(skipOuter(mod, leaf).kind) &&
        mod.facts.carried(withoutNullish(mod, typeAt(mod, leaf))).length > 0;
    });
    return leaves.length ? [{ argument, index, leaves }] : [];
  });
  if (!inputs.length && !returning.length) return false;
  // (What the call gives back is not used: nothing comes back to read.)
  let at: Ast.Node = call;
  while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
  const used = at.parent?.kind !== k.ExpressionStatement && at.parent?.kind !== k.VoidExpression;
  // (A value typed any beside a function that returns data: the code may keep what it returns there, `useImperativeHandle(ref, () => todo)`.)
  const { TypeFlags } = mod.host.backend.sync;
  const anyBeside = returning.length > 0 && call.arguments.some((argument) => !functionGiven(mod, argument) && argument.kind !== k.SpreadElement &&
    !carriedAt(mod, argument).length && anyKept(mod, typeAt(mod, argument)));
  if (!used && !anyBeside) return false;
  const comesBack = used && anyStands(mod, mod.checker.getReturnTypeOfSignature(signature));
  if (!comesBack && !anyBeside) return false;
  const declared = signature.getTarget();
  if (!declared) return false;
  const callee = shortText(mod, skipOuter(mod, call.expression));
  const said = (input: Ast.Node) => {
    const start = input.getStart(mod.sourceFile);
    return mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= start && diagnostic.end >= input.end);
  };
  const report = (input: Ast.Node, index: number | undefined, how: string) => {
    if (said(input)) return;
    const own = mod.checker.typeToString(typeAt(mod, input));
    // (Beside a `null` it starts as, `reduce(..., null)`, the type is the data or null.)
    const typed = call.arguments.some((argument) => skipOuter(mod, argument).kind === k.NullKeyword) && !/\bnull\b/.test(own) ? `${own} | null` : own;
    const source = anySource(mod, call, index);
    const lost = `"${shortText(mod, input)}" is schema data (${own}) ${how} ${callee}, which types it any because ${source?.why ?? 'another of its arguments is typed any'}, ` +
      'so the fields read from what comes back cannot be followed back to the query and are not fetched.';
    let advice = source?.advice?.(typed) ?? `Write the call's type arguments with ${typed} for the data (${callee}<${typed}>(...)), or type that argument without any`;
    // A hook that keeps what it is given across renders: typed by the data, it is TACTIQL1001 (where it is read, which query's
    // data it holds cannot be told), except a reducer's state, followed without an init function (see `findReducerUse`).
    const hook = stateHook(mod, call.expression);
    const library = !!signature.declaration && isExternalPath(signature.declaration.path);
    if (hook === 'useReducer' && call.arguments.length > 2) advice += `, and compute the first state in place: ${callee}(reducer, init(arg))`;
    else if (hook && hook !== 'useReducer' && library) {
      const one = shortText(mod, input);
      advice = `Keep its id instead (${one}.id, in what ${callee} keeps), and read the fields from ${one} where they are shown`;
    }
    reportAt(mod, 'error', codes.typedAny, input, `${lost} ${advice}${importNote(mod, own, source?.file ?? mod.file)}.`, { recipe: 'type-inferred-any' });
  };
  for (const { argument, index, input } of comesBack ? inputs : []) {
    const given = typeAt(mod, argument);
    if (!anyStands(mod, mod.facts.parameterType(signature, index), given)) continue;
    if (anyStands(mod, mod.facts.parameterType(declared, index), given)) continue;
    report(input, index, 'handed to');
    return true;
  }
  const { SignatureKind } = mod.host.backend.sync;
  const returnOf = (type: Sync.Type) => mod.checker.getSignaturesOfType(withoutNullish(mod, type), SignatureKind.Call).map((each) => mod.checker.getReturnTypeOfSignature(each));
  for (const { index, leaves } of returning) {
    const into = returnOf(mod.facts.parameterType(signature, index));
    const intoDeclared = returnOf(mod.facts.parameterType(declared, index));
    if (comesBack && into.some((type) => anyStands(mod, type)) && !intoDeclared.some((type) => anyStands(mod, type))) {
      const leaf = leaves.find((each) => into.some((type) => anyStands(mod, type, typeAt(mod, each))));
      if (leaf) {
        report(leaf, undefined, 'that a function it is given returns to');
        return true;
      }
    }
    if (!anyBeside) continue;
    // What it returns is of a type parameter bound by another the call infers as any (`useImperativeHandle<T, R extends T>(ref:
    // Ref<T>, init: () => R)` given a `Ref<any>`): the code keeps it where that other one is, typed any, and reads of it there
    // are not followed. Only where another argument's declared type holds that type parameter inside it (a ref, a box).
    const bounds = intoDeclared.flatMap((type) => type.flags & TypeFlags.TypeParameter ? [mod.checker.getConstraintOfTypeParameter(type as Sync.TypeParameter)] : [])
      .filter((bound): bound is Sync.Type => !!bound && !!(bound.flags & TypeFlags.TypeParameter));
    if (!bounds.length) continue;
    const parameters = declared.getTypeParameters();
    const typeArguments = signature.getTypeArguments();
    for (const bound of bounds) {
      const position = parameters.findIndex((parameter) => parameter.id === bound.id);
      if (position < 0 || !typeArguments[position] || !anyStands(mod, typeArguments[position]!)) continue;
      const keeper = call.arguments.findIndex((argument, other) => other !== index && argument.kind !== k.SpreadElement && !functionGiven(mod, argument) &&
        !(mod.facts.parameterType(declared, other).flags & TypeFlags.TypeParameter) && holdsTypeParameter(mod, mod.facts.parameterType(declared, other), bound) &&
        anyKept(mod, typeAt(mod, argument)));
      const leaf = keeper >= 0 ? leaves[0] : undefined;
      if (!leaf || said(leaf)) continue;
      // (Data inside what it returns, `({ todo })`: the fields go in its place.)
      const inner = skipOuter(mod, leaf);
      const data = dataPart(mod, inner) ?? leaf;
      const own = mod.checker.typeToString(typeAt(mod, leaf));
      const holder = call.arguments[keeper]!;
      // (Which fields its readers read through the handle the compiler cannot see: `fieldsToHand`, with what to write there.)
      const fields = fieldsToHand(mod, mod.facts.carried(withoutNullish(mod, typeAt(mod, data))));
      const text = shortText(mod, data);
      const plain = `{ ${fields.map((field) => `${field}: ${text}.${field}`).join(', ')} }`;
      reportAt(mod, 'error', codes.typedAny, leaf,
        `"${shortText(mod, leaf)}" is schema data (${own}) that a function it is given returns to ${callee}, which keeps it in "${shortText(mod, holder)}", typed ` +
          `${mod.checker.typeToString(typeAt(mod, holder))}, where any stands for it, so the fields read from it there cannot be followed back to the query and ` +
          `are not fetched. ${same(data, leaf) ? `Return the fields its readers need as a plain object: (${plain})` : `Put the fields its readers need in place of "${text}": ${plain}`}.` +
          unseenNote(mod, plain, 'its readers read'),
        { recipe: 'return-read-fields' });
      return true;
    }
  }
  return false;
}

/** Whether a declared type holds a type parameter in its type arguments, union members or the members of an object type written out (3 levels): `RefObject<T | null> | null`, `{ current: T | null }`. */
function holdsTypeParameter(mod: ModuleAnalysis, type: Sync.Type, parameter: Sync.Type, depth = 0): boolean {
  const { TypeFlags, ObjectFlags } = mod.host.backend.sync;
  if (type.id === parameter.id) return true;
  if (depth > 3) return false;
  if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => holdsTypeParameter(mod, member, parameter, depth + 1));
  if (!(type.flags & TypeFlags.Object)) return false;
  if (type.getAliasTypeArguments().some((argument) => holdsTypeParameter(mod, argument, parameter, depth + 1))) return true;
  if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) return mod.facts.typeArguments(type).some((argument) => holdsTypeParameter(mod, argument, parameter, depth + 1));
  // (An object type written out, `{ current: T | null }`: its members.)
  if (!((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous) || mod.facts.callSignaturesOf(type).length) return false;
  const members = mod.checker.getPropertiesOfType(type);
  return mod.facts.typesOfSymbols(members).some((member) => holdsTypeParameter(mod, member, parameter, depth + 1));
}

/**
 * Whether `any` is in a value's type anywhere a value can be kept: itself, a union's member, a type argument (of a
 * reference or an alias: `Ref<any>`, preact's `RefObject<any>`), a member of an object type written out (`{ current: any }`),
 * 3 levels, or where `anyStands` finds it (a member of an object type of the project).
 */
function anyKept(mod: ModuleAnalysis, type: Sync.Type, depth = 0): boolean {
  const { TypeFlags, ObjectFlags } = mod.host.backend.sync;
  if (type.flags & TypeFlags.Any) return true;
  if (depth > 3) return false;
  if (type.getAliasTypeArguments().some((argument) => anyKept(mod, argument, depth + 1))) return true;
  if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => anyKept(mod, member, depth + 1));
  if (!(type.flags & TypeFlags.Object)) return false;
  const flags = (type as Sync.ObjectType).objectFlags;
  if (flags & ObjectFlags.Reference) return mod.facts.typeArguments(type).some((argument) => anyKept(mod, argument, depth + 1));
  // (An object type written out, a library's too: `{ current: any }`.)
  if (flags & ObjectFlags.Anonymous && !mod.facts.callSignaturesOf(type).length) {
    return mod.facts.typesOfSymbols(mod.checker.getPropertiesOfType(type)).some((member) => anyKept(mod, member, depth + 1));
  }
  // (An object type of the project with a member typed any: `Ref<{ todo: any }>`.)
  return anyStands(mod, type);
}

/** Whether a type the checker inferred is any, or a list or an object written out with any in it (`{ todo: any }`). */
function inferredAnyIn(mod: ModuleAnalysis, type: Sync.Type, depth = 0): boolean {
  const { TypeFlags, ObjectFlags } = mod.host.backend.sync;
  if (type.flags & TypeFlags.Any) return true;
  if (depth > 2) return false;
  if (type.flags & TypeFlags.Union) return (type as Sync.UnionType).getTypes().some((member) => inferredAnyIn(mod, member, depth + 1));
  if (!(type.flags & TypeFlags.Object)) return false;
  if (mod.facts.isList(type)) return listItemTypes(mod, type).some((item) => inferredAnyIn(mod, item, depth + 1));
  if (!((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous) || mod.facts.callSignaturesOf(type).length) return false;
  return mod.facts.typesOfSymbols(mod.checker.getPropertiesOfType(type)).some((member) => inferredAnyIn(mod, member, depth + 1));
}

/** The first value of an object or list written out that is schema data by its type (`({ todo })`, `[todo]`), not inside a function. */
function dataPart(mod: ModuleAnalysis, literal: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  const parts: readonly Ast.Node[] = literal.kind === k.ObjectLiteralExpression ? (literal as Ast.ObjectLiteralExpression).properties.flatMap((property): Ast.Node[] =>
    property.kind === k.PropertyAssignment ? [(property as Ast.PropertyAssignment).initializer] : property.kind === k.ShorthandPropertyAssignment ? [property.name!] : [])
    : literal.kind === k.ArrayLiteralExpression ? (literal as Ast.ArrayLiteralExpression).elements.filter((element) => element.kind !== k.SpreadElement) : [];
  return parts.find((part) => !isFunctionLiteral(mod, skipOuter(mod, part)) && (carriedAt(mod, part).length > 0 || skipOuter(mod, part).kind === k.Identifier) &&
    mod.facts.carried(withoutNullish(mod, typeAt(mod, part))).length > 0);
}

/** A function given as an argument: written there, or a function or a `const` of one this module declares, named there. */
function functionGiven(mod: ModuleAnalysis, argument: Ast.Node, anywhere = false): FnNode | undefined {
  const k = mod.kind;
  const inner = skipOuter(mod, argument);
  if (isFunctionLiteral(mod, inner)) return inner as FnNode;
  if (inner.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, inner);
  if (!declaration || (anywhere ? isExternalPath(declaration.getSourceFile().fileName) : declaration.getSourceFile() !== mod.sourceFile)) return undefined;
  if (declaration.kind === k.FunctionDeclaration && (declaration as Ast.FunctionDeclaration).body) return declaration as FnNode;
  if (declaration.kind !== k.VariableDeclaration || !isConstName(mod, (declaration as Ast.VariableDeclaration).name)) return undefined;
  const initializer = (declaration as Ast.VariableDeclaration).initializer;
  const fn = initializer && skipOuter(mod, initializer);
  return fn && isFunctionLiteral(mod, fn) ? fn as FnNode : undefined;
}

/**
 * Whether an argument can make a generic call infer `any`, asked before the checker is: a function of the project with
 * `any` written in a parameter's type or its return type (`reduce(state: any, ...)`, of another module too), or a value
 * whose type, known already for a name or a member, is `any` or an alias given `any` (`Ref<any>`, `Ref<{ todo: any }>`).
 */
function mayInferAny(mod: ModuleAnalysis, argument: Ast.Node): boolean {
  const k = mod.kind;
  if (argument.kind === k.SpreadElement) return false;
  const fn = functionGiven(mod, argument, true);
  if (fn) {
    const writesAny = (node: Ast.Node | undefined): boolean => {
      if (!node) return false;
      if (node.kind === k.AnyKeyword) return true;
      let found = false;
      node.forEachChild((child) => {
        found ||= writesAny(child);
      });
      return found;
    };
    return fn.parameters.some((parameter) => writesAny(parameter.type)) || writesAny(fn.type);
  }
  const inner = skipOuter(mod, argument);
  if (inner.kind !== k.Identifier && inner.kind !== k.PropertyAccessExpression && inner.kind !== k.ElementAccessExpression) return false;
  const { TypeFlags, ObjectFlags } = mod.host.backend.sync;
  const type = typeAt(mod, argument);
  if (type.flags & TypeFlags.Any) return true;
  return type.getAliasTypeArguments().some((given) => given.flags & TypeFlags.Any ||
    (given.flags & TypeFlags.Object && (given as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous && inferredAnyIn(mod, given)));
}

/**
 * The parameter typed `any` of a function given to a call beside schema data, which made the call infer `any` for the
 * data (`reduce(state: any, ...)` given to `useReducer`): written in the call, or a function or `const` of one of this
 * module named there. Each other argument is looked at; only one such parameter is named, and nothing when it is not one
 * written `any` of a function this module declares.
 */
function anySource(mod: ModuleAnalysis, call: Ast.CallExpression, dataIndex: number | undefined): { why: string; advice?: (own: string) => string; file?: string } | undefined {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  for (const [index, argument] of call.arguments.entries()) {
    if (index === dataIndex || argument.kind === k.SpreadElement) continue;
    const fn = functionGiven(mod, argument, true);
    if (!fn) {
      if (typeAt(mod, argument).flags & TypeFlags.Any) return { why: `"${shortText(mod, argument)}" is typed any` };
      continue;
    }
    const named = isFunctionLiteral(mod, skipOuter(mod, argument)) ? 'the function it is given' : `"${shortText(mod, argument)}"`;
    // (A function of another module: the type is imported there.)
    const file = fn.getSourceFile() === mod.sourceFile ? undefined : fn.getSourceFile().fileName;
    for (const parameter of fn.parameters) {
      const type = parameter.type;
      if (!type || parameter.name.kind !== k.Identifier) continue;
      const name = foreignText(mod, parameter.name);
      if (type.kind === k.AnyKeyword && !parameter.dotDotDotToken) {
        return {
          why: `"${name}" of ${named} is typed any`,
          advice: (own) => `Type "${name}" as ${own}${file ? ` where "${shortText(mod, argument)}" is declared` : ''}`,
          file,
        };
      }
      if (parameter.dotDotDotToken && type.kind === k.ArrayType && (type as Ast.ArrayTypeNode).elementType.kind === k.AnyKeyword) {
        return {
          why: `the rest parameter "${name}" of ${named} is typed any[]`,
          advice: (own) => `Declare its first parameter on its own, typed ${own}, before "...${name}", and read that where the body reads ${name}[0]`,
          file,
        };
      }
    }
    if (fn.type?.kind === k.AnyKeyword) return { why: `${named} returns any`, advice: (own) => `Type what ${named} returns as ${own}`, file };
  }
  return undefined;
}

