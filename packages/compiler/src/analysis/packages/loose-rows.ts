/**
 * A package given rows whose type parameter it takes, that calls a function written beside them with values it types any
 * (`columns: { render(row: any): ReactNode }[]`): nothing says those are the rows, so what the function reads of them is
 * neither selected nor missed by the type checker. Said where it reads a name that is a field of the rows.
 */
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { FnNode } from '../analysis-types.ts';
import { usesOf } from '../argument-sites.ts';
import type { KeyCall } from '../callbacks/key-call.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { declarationOf, typeAt } from '../checker-access.ts';
import { memoized } from '../contexts/context-readers.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { typedParameter } from '../owners/callbacks-given.ts';
import { unionMembers } from './row-types.ts';
import { shortText } from '../provenance.ts';
import { writtenValue } from '../resolution/lost-reads.ts';
import { heldTypenames } from '../resolution/loose-values.ts';
import { isExternalPath } from '../builtins.ts';
import { isFnNode, isFunctionLiteral, isWrapper, literalKey, reportAt, skipOuter } from '../syntax-helpers.ts';

/** How deep a row is looked for in what the package hands over (`params.row.done`, `info.row.original.done`). */
const STEPS = 3;

/** A function the package may call with a row, and the parameter it reads one from. */
interface LooseRead extends FieldRead { readonly fn: FnNode; readonly parameter: Ast.ParameterDeclaration }

/** What is read of a value typed any: a field, or (`handed`) all that a place typed as the row reads; `direct` where on the parameter itself. */
interface FieldRead { readonly field: string; readonly direct: boolean; readonly handed?: string }

/** Reports each function beside the data of a package's call that reads a field of it on a parameter typed any (TACTIQL1352). */
export function sayLooseRows(mod: ModuleAnalysis, c: KeyCall, callee: string): void {
  const { typenames, rowsText, names } = c;
  const isField = (name: string) => !names.has(name) && typenames.some((typename) => !!mod.schema.field(typename, name) &&
    name !== '__typename' && !mod.host.keyFieldsOf(typename).includes(name));
  for (const { value, expected } of functionsBeside(mod, c)) {
    const read = looseRead(mod, value, expected, isField);
    if (!read || mod.reportedKeys.has(keyOf(read.parameter))) continue;
    mod.reportedKeys.add(keyOf(read.parameter));
    const row = typenames.join(' | ');
    const inline = isFunctionLiteral(mod, read.fn);
    const named = read.parameter.name.kind === mod.kind.Identifier;
    const parameter = named ? `"${shortText(mod, read.parameter.name)}"` : 'its parameter';
    // (A method in the object is not followed to the rows, an arrow function is: `render: (row: Todo) => ...`.)
    const method = read.fn.kind === mod.kind.MethodDeclaration;
    const typed = !read.direct ? `the member of ${parameter} that holds the row as ${row}`
      : inline ? `it as a row, ${typedParameter(mod, read.fn as Ast.ArrowFunction, read.parameter, row)}` : `${parameter} as ${row}`;
    reportAt(mod, 'error', codes.libraryAny, read.parameter,
      `"${callee}" is given ${row} data ("${rowsText}") and may call this function with it, as a value it types any, and the function ` +
        `${read.handed ? `hands it on as ${read.handed}` : `reads "${read.field}" ${read.direct ? 'of' : 'below'} ${parameter}, a name of a field of ${row}`}: nothing ties the two, so ${read.handed ? 'what is read there is not fetched' : 'the field is not fetched for this read'} and would be missing at run time. ` +
        `${method ? 'Write it as an arrow function and type' : 'Type'} ${typed}, and what it reads is selected. If ${parameter === 'its parameter' ? 'that' : parameter} is something else, give it its own type.`,
      { recipe: 'type-the-row' });
  }
}

/** The functions written in a call's arguments or an element's props, but in the data itself, each with the type of its place. */
function functionsBeside(mod: ModuleAnalysis, c: KeyCall): { value: FnNode; expected: Sync.Type | undefined }[] {
  const k = mod.kind;
  const data = c.input.expression;
  const out: { value: FnNode; expected: Sync.Type | undefined }[] = [];
  const seen = new Set<string>();
  // (`place`: where a name followed to its value stands, which says what the package calls the function with.)
  const walk = (given: Ast.Node, depth: number, place = given): void => {
    if (depth > 8 || (given.pos <= data.pos && data.end <= given.end && same(skipOuter(mod, given), skipOuter(mod, data)))) return;
    const node = skipOuter(mod, memoized(mod, given));
    const key = `${node.getSourceFile().fileName}:${keyOf(node)}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (isFnNode(mod, node)) {
      out.push({ value: node, expected: mod.checker.getContextualType(place as Ast.Expression) });
    } else if (node.kind === k.ObjectLiteralExpression) {
      for (const property of (node as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.PropertyAssignment) walk((property as Ast.PropertyAssignment).initializer, depth + 1);
        else if (property.kind === k.ShorthandPropertyAssignment) walk((property as Ast.ShorthandPropertyAssignment).name, depth + 1);
        else if (property.kind === k.SpreadAssignment) walk((property as Ast.SpreadAssignment).expression, depth + 1);
        else if (property.kind === k.MethodDeclaration) out.push({ value: property as Ast.MethodDeclaration, expected: undefined });
      }
    } else if (node.kind === k.ArrayLiteralExpression) {
      for (const element of (node as Ast.ArrayLiteralExpression).elements) walk(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, depth + 1);
    } else if (node.kind === k.ConditionalExpression) {
      walk((node as Ast.ConditionalExpression).whenTrue, depth + 1);
      walk((node as Ast.ConditionalExpression).whenFalse, depth + 1);
    } else if (node.kind === k.BinaryExpression) {
      walk((node as Ast.BinaryExpression).left, depth + 1);
      walk((node as Ast.BinaryExpression).right, depth + 1);
    } else if (node.kind === k.Identifier) {
      const declaration = declarationOf(mod, node);
      if (declaration?.kind === k.FunctionDeclaration && declaration.getSourceFile().fileName === mod.file && (declaration as Ast.FunctionDeclaration).body) {
        out.push({ value: declaration as Ast.FunctionDeclaration, expected: mod.checker.getContextualType(node as Ast.Expression) });
      } else {
        const written = writtenValue(mod, node);
        if (!same(written, node)) walk(written, depth + 1, place);
      }
    }
  };
  if (c.call) for (const argument of (c.node as Ast.CallExpression).arguments ?? []) walk(argument, 0);
  else for (const attribute of (c.node as Ast.JsxOpeningLikeElement).attributes.properties) {
    if (attribute.kind === k.JsxSpreadAttribute) walk((attribute as Ast.JsxSpreadAttribute).expression, 0);
    else {
      const value = (attribute as Ast.JsxAttribute).initializer;
      if (value?.kind === k.JsxExpression && (value as Ast.JsxExpression).expression) walk((value as Ast.JsxExpression).expression!, 0);
    }
  }
  return out;
}

/** The first field a function reads on a parameter that is any, where the package does not say what it hands over there. */
function looseRead(mod: ModuleAnalysis, fn: FnNode, expected: Sync.Type | undefined, isField: (name: string) => boolean): LooseRead | undefined {
  const { TypeFlags } = mod.host.backend.sync;
  // (Of a union, lodash's `iteratee?: ListIterator<T, unknown> | PropertyName | ...`: the function in it.)
  const signature = (expected ? unionMembers(mod, [withoutNullish(mod, expected)]) : []).flatMap((member) => mod.facts.callSignaturesOf(member))[0];
  const loose = (type: Sync.Type) => !!(type.flags & (TypeFlags.Any | TypeFlags.Unknown));
  for (const [index, parameter] of fn.parameters.entries()) {
    // Typed any by the app alone (`(event: any) => event.type` of a handler the package calls with an event): what the package says it is.
    const handed = signature && index < signature.parameters.length ? mod.facts.parameterType(signature, index) : typeAt(mod, parameter);
    // (Where the package's type says it is the row, the any written here is TACTIQL1160 at the parameter.)
    if (!loose(handed) && !looseMembers(mod, handed)) continue;
    const found = fieldRead(mod, parameter.name, isField, 0);
    if (found) return { fn, parameter, ...found };
  }
  return undefined;
}

/** Whether a type has a member typed any, which may be the row (`{ row: any; index: number }`). */
function looseMembers(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const bare = withoutNullish(mod, type);
  if (!(bare.flags & (TypeFlags.Object | TypeFlags.Intersection)) || mod.facts.isList(bare)) return false;
  return mod.facts.typesOfSymbols(mod.checker.getPropertiesOfType(bare)).some((member) => !!member && !!(member.flags & TypeFlags.Any));
}

/**
 * Where a value typed any goes on as a row: an argument, a prop or a typed const of the project that takes the data's type,
 * or an object with a field of it (`<Row todo={row} />`, `show(row)` of `show(item: { done: boolean })`).
 */
function handedAsRow(mod: ModuleAnalysis, value: Ast.Node, isField: (name: string) => boolean): { field: string; handed: string } | undefined {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  const { parent } = value;
  const argument = (parent?.kind === k.CallExpression || parent?.kind === k.NewExpression) && !same((parent as Ast.CallExpression).expression, value);
  const cast = parent?.kind === k.AsExpression ? typeAt(mod, parent) : undefined;
  const declared = parent?.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).type ? typeAt(mod, (parent as Ast.VariableDeclaration).name) : undefined;
  const taken = cast ?? declared ?? (argument || (parent?.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute)
    ? mod.checker.getContextualType(value as Ast.Expression) : undefined);
  const type = taken && withoutNullish(mod, taken);
  if (!type || !(type.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union)) || mod.facts.isList(type)) return undefined;
  const held = heldTypenames(mod, type).length > 0;
  // (A cast to the data's own type, or a const typed so, is a read of data from nowhere: TACTIQL1001 at it.)
  if (held && (cast || declared)) return undefined;
  if (!held && (type.getSymbol()?.declarations ?? []).some((each) => isExternalPath(each.path))) return undefined;
  const field = mod.checker.getPropertiesOfType(type).find((property) => isField(property.name))?.name;
  return field === undefined ? undefined : { field, handed: mod.checker.typeToString(type) };
}

/** The field read on what a name or pattern holds, a few members down; `direct` where on the value itself. */
function fieldRead(mod: ModuleAnalysis, name: Ast.Node, isField: (name: string) => boolean, depth: number): FieldRead | undefined {
  const k = mod.kind;
  const { TypeFlags } = mod.host.backend.sync;
  if (depth >= STEPS) return undefined;
  if (name.kind === k.ObjectBindingPattern) {
    for (const element of (name as Ast.ObjectBindingPattern).elements) {
      const key = element.dotDotDotToken || !element.name ? undefined : nameOfProperty(mod, element.propertyName ?? element.name);
      if (!element.name) continue;
      if (key !== undefined && isField(key) && typeAt(mod, name).flags & TypeFlags.Any) return { field: key, direct: depth === 0 };
      const below = fieldRead(mod, element.name, isField, element.dotDotDotToken ? depth : depth + 1);
      if (below) return below;
    }
    return undefined;
  }
  if (name.kind !== k.Identifier) return undefined;
  for (const use of usesOf(mod, name as Ast.Identifier)) {
    let top: Ast.Node = use;
    for (let steps = depth; steps < STEPS; steps++) {
      const loose = !!(typeAt(mod, top).flags & TypeFlags.Any);
      const handed = loose ? handedAsRow(mod, top, isField) : undefined;
      if (handed) return { ...handed, direct: steps === 0 };
      while (top.parent && isWrapper(mod, top.parent)) top = top.parent;
      const parent = top.parent;
      if (parent?.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, top)) {
        const below = fieldRead(mod, (parent as Ast.VariableDeclaration).name, isField, steps);
        if (below) return below;
        break;
      }
      const key = parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, top) ? (parent as Ast.PropertyAccessExpression).name.text
        : parent?.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, top) ? literalKey(mod, (parent as Ast.ElementAccessExpression).argumentExpression) : undefined;
      if (key === undefined) break;
      if (isField(key) && typeAt(mod, top).flags & TypeFlags.Any) return { field: key, direct: steps === 0 };
      top = parent!;
    }
  }
  return undefined;
}
