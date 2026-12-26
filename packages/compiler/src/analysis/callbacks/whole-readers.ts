/**
 * The built-ins that read every field of the object they are given (`JSON.stringify`, `Object.keys`), by whatever name
 * the code calls them or hands them on.
 */
import type { Ast } from '../../checker/backend.ts';
import { isLanguageLibPath } from '../builtins.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeTarget } from '../returns/settled-bindings.ts';
import { typeAt } from '../checker-access.ts';
import { literalKey, skipOuter } from '../syntax-helpers.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { isGlobalObject } from '../spreads/held-values.ts';

/** Their owners by member, with the name of the owner's type in the language's library. */
const OWNERS: ReadonlyMap<string, readonly [owner: string, type: string]> = new Map<string, readonly [string, string]>([
  ['stringify', ['JSON', 'JSON']],
  ['ownKeys', ['Reflect', 'Reflect']],
  ...['keys', 'values', 'entries', 'getOwnPropertyNames', 'getOwnPropertyDescriptors'].map((name): [string, readonly [string, string]] => [name, ['Object', 'ObjectConstructor']]),
]);

/** By the syntax alone: the names a module gives to a member called as one of them (`const keys = Object.keys`, `const { stringify } = JSON`, `{ list: Object.values }`). */
function readerNames(mod: ModuleAnalysis): ReadonlySet<string> {
  const k = mod.kind;
  if (mod.readerNames) return mod.readerNames;
  const names = new Set<string>();
  const member = (value: Ast.Node | undefined): boolean => {
    const node = value && skipOuter(mod, value);
    if (node?.kind === k.Identifier) return names.has((node as Ast.Identifier).text);
    const name = node?.kind === k.PropertyAccessExpression ? (node as Ast.PropertyAccessExpression).name.text
      : node?.kind === k.ElementAccessExpression ? literalKey(mod, (node as Ast.ElementAccessExpression).argumentExpression) : undefined;
    return name !== undefined && (OWNERS.has(name) || names.has(name));
  };
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.VariableDeclaration || node.kind === k.PropertyAssignment) {
      const { name, initializer } = node as Ast.VariableDeclaration;
      const text = node.kind === k.PropertyAssignment ? nameOfProperty(mod, name as Ast.PropertyName) : name.kind === k.Identifier ? (name as Ast.Identifier).text : undefined;
      if (text !== undefined && member(initializer)) names.add(text);
    } else if (node.kind === k.BindingElement && (node as Ast.BindingElement).name?.kind === k.Identifier) {
      const { name, propertyName } = node as Ast.BindingElement;
      const from = nameOfProperty(mod, (propertyName ?? name) as Ast.PropertyName);
      if (from !== undefined && (OWNERS.has(from) || names.has(from))) names.add((name as Ast.Identifier).text);
    }
    node.forEachChild(visit);
  };
  if ([...OWNERS.keys()].some((name) => mod.sourceFile.text.includes(name))) mod.sourceFile.forEachChild(visit);
  return mod.readerNames = names;
}

/**
 * The built-in a value is, written with its owner (`Object.keys`): named in place, under a name the module gives it, on an
 * object it is kept in, or on another name of its owner (`globalThis.Object.keys`). Asked by name first.
 */
export function wholeReaderOf(mod: ModuleAnalysis, value: Ast.Node, depth = 0): string | undefined {
  const k = mod.kind;
  const node = skipOuter(mod, value);
  let name: string | undefined;
  let owner: Ast.Node | undefined;
  if (node.kind === k.Identifier) name = (node as Ast.Identifier).text;
  else if (node.kind === k.PropertyAccessExpression) [name, owner] = [(node as Ast.PropertyAccessExpression).name.text, (node as Ast.PropertyAccessExpression).expression];
  else if (node.kind === k.ElementAccessExpression) {
    [name, owner] = [literalKey(mod, (node as Ast.ElementAccessExpression).argumentExpression), (node as Ast.ElementAccessExpression).expression];
  }
  if (name === undefined || depth > 4) return undefined;
  const known = owner && OWNERS.get(name);
  if (known && isGlobalObject(mod, owner!, known[0])) return `${known[0]}.${name}`;
  if (!known && !readerNames(mod).has(name)) return undefined;
  const target = calleeTarget(mod, node);
  const declared = target?.symbol?.valueDeclaration;
  if (!target || !declared) return undefined;
  const of = OWNERS.get(target.text);
  if (of && target.receiver && isLanguageLibPath(declared.path)) {
    return typeAt(mod, target.receiver).getSymbol()?.name === of[1] ? `${of[0]}.${target.text}` : undefined;
  }
  // (`const by = { list: Object.values }`, `by.list`.)
  const held = declared.kind === k.PropertyAssignment ? declared.resolve() as Ast.PropertyAssignment | undefined : undefined;
  return held?.getSourceFile() === mod.sourceFile ? wholeReaderOf(mod, held.initializer, depth + 1) : undefined;
}
