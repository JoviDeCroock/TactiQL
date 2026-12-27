/**
 * Schema data put into a list, Map, Set or record whose values are typed so they say nothing of it (`const cache = new
 * Map<string, unknown>()`, `cache.set(id, artist)`), and taken out of it by code that says what it is itself (`(cache.get(id)
 * as { slug?: string }).slug`). As for a member typed loosely (see `unnamed-members.ts`), said from both ends: a container
 * some code puts data in and some code takes a value from. Told apart by where the variable or the member holding it is declared.
 */
import type { Ast } from '../../checker/backend.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isExternalPath } from '../builtins.ts';
import { declarationOf, symbolAt, typeAt } from '../checker-access.ts';
import { heldTypenames } from '../resolution/loose-values.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { shortText } from '../provenance.ts';
import { skipOuter } from '../syntax-helpers.ts';
import { usesOf } from '../argument-sites.ts';
import { skipOuterUp } from '../bindings/container-puts.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { looseData } from './loose-places.ts';
import { resultUnused } from '../places/defaults.ts';
import { resolve } from '../resolution/traced-values.ts';
import type { LooseMember } from './unnamed-members.ts';

/** Methods that put a value in, or ask for none back. */
const TAKE_NOTHING: ReadonlySet<string> = new Set(['push', 'unshift', 'fill', 'set', 'add', 'has', 'delete', 'clear', 'includes', 'indexOf', 'lastIndexOf']);
/** Methods that give one value back. */
const GIVE_ONE: ReadonlySet<string> = new Set(['get', 'at', 'pop', 'shift', 'find', 'findLast']);

/** Methods that hand what a container holds to a function they are given: not nothing, though they give nothing back. */
const CALL_BACK: ReadonlySet<string> = new Set(['forEach']);

/** The variable or the member of the project's that holds a container: of `cache.current` of a ref, the ref. */
function holderOf(mod: ModuleAnalysis, node: Ast.Node): LooseMember | undefined {
  const k = mod.kind;
  const plain = skipOuter(mod, node);
  if (plain.kind === k.PropertyAccessExpression) {
    const { name, expression } = plain as Ast.PropertyAccessExpression;
    const declared = symbolAt(mod, name)?.declarations ?? [];
    if (!declared.length || declared.some((each) => isExternalPath(each.path))) return holderOf(mod, expression);
    return { name: name.text, declared: declared.map((each) => `${each.path}#${each.index}`) };
  }
  if (plain.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, plain);
  if (!declaration || isExternalPath(declaration.getSourceFile().fileName)) return undefined;
  return { name: (plain as Ast.Identifier).text, declared: [keyOf(declaration)] };
}

/** `value` put into the container `into`, typed loosely: what takes it from there is looked for in the project (`containerUses`). */
export function putInLoose(mod: ModuleAnalysis, value: Ast.Node, into: Ast.Node): void {
  const holder = holderOf(mod, into);
  if (!holder) return;
  const typenames = [...new Set([...carriedAt(mod, value), ...heldTypenames(mod, typeAt(mod, value)), ...looseData(mod, value)])];
  if (typenames.length) mod.keptLoosely.push({ ...holder, container: shortText(mod, into), typed: mod.checker.typeToString(typeAt(mod, into)), node: value, typenames });
}

/** Where this module takes what `containers` hold out of them, for more than to compare it. */
export function containerUses(mod: ModuleAnalysis, containers: readonly LooseMember[], usedAt: (value: Ast.Node) => readonly Ast.Node[]): { member: LooseMember; use: Ast.Node }[] {
  const k = mod.kind;
  const names = new Set(containers.map((each) => each.name));
  const out: { member: LooseMember; use: Ast.Node }[] = [];
  /** The uses of a value out of the container named at `reference`. */
  const taken = (reference: Ast.Node, depth: number): readonly Ast.Node[] => {
    let node = reference;
    let up = skipOuterUp(mod, node.parent);
    const through = () => { node = up; up = skipOuterUp(mod, node.parent); };
    // (`cache.current` of a ref, `holder.cache` where the holder is what is named.)
    while (up.kind === k.PropertyAccessExpression && up.parent.kind !== k.CallExpression && foreignMember(mod, up as Ast.PropertyAccessExpression)) through();
    if (up.kind === k.PropertyAccessExpression && same(skipOuter(mod, (up as Ast.PropertyAccessExpression).expression), skipOuter(mod, node))) {
      const method = (up as Ast.PropertyAccessExpression).name.text;
      const call = skipOuterUp(mod, up.parent);
      if (call.kind !== k.CallExpression || !same(skipOuter(mod, (call as Ast.CallExpression).expression), up)) return usedAt(up);
      return TAKE_NOTHING.has(method) || resultUnused(mod, call) && !CALL_BACK.has(method) ? [] : GIVE_ONE.has(method) ? usedAt(call) : [call];
    }
    if (up.kind === k.ElementAccessExpression && same(skipOuter(mod, (up as Ast.ElementAccessExpression).expression), skipOuter(mod, node))) return usedAt(up);
    // (`for (const [id, row] of cache)`: each name there, but one the compiler follows to the data.)
    if (up.kind === k.ForOfStatement && (up as Ast.ForOfStatement).initializer.kind === k.VariableDeclarationList) {
      const names = namesIn((up as Ast.ForOfStatement).initializer).flatMap((name) => usesOf(mod, name)).filter((use) => !resolve(mod, use).targets.length);
      return names.flatMap((name) => usedAt(name));
    }
    // (`const cache = held;`: the same container.)
    if (up.kind === k.VariableDeclaration && (up as Ast.VariableDeclaration).name.kind === k.Identifier && depth < 4) {
      return usesOf(mod, (up as Ast.VariableDeclaration).name as Ast.Identifier).flatMap((use) => taken(use, depth + 1));
    }
    return usedAt(node);
  };
  const namesIn = (node: Ast.Node): Ast.Identifier[] => {
    const found: Ast.Identifier[] = [];
    const look = (each: Ast.Node): void => {
      const { name } = each as Ast.VariableDeclaration;
      if ((each.kind === k.VariableDeclaration || each.kind === k.BindingElement) && name?.kind === k.Identifier) found.push(name as Ast.Identifier);
      each.forEachChild(look);
    };
    look(node);
    return found;
  };
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.ImportDeclaration) {
      // (`import { cache as held }`: used by the name it has here.)
      if (names.size) renamed(node);
      return;
    }
    if (node.kind === k.ExportDeclaration) return;
    if (node.kind === k.Identifier && names.has((node as Ast.Identifier).text) && !isNameOf(mod, node)) {
      const { parent } = node;
      const reference = parent.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).name === node ? parent : node;
      const uses = taken(reference, 0);
      const holder = uses.length ? holderOf(mod, reference) : undefined;
      const member = holder && containers.find((each) => each.declared.some((at) => holder.declared.includes(at)));
      if (member) for (const use of uses) out.push({ member, use });
    }
    node.forEachChild(visit);
  };
  const renamed = (node: Ast.Node): void => {
    if (node.kind === k.ImportSpecifier) {
      const { propertyName, name } = node as Ast.ImportSpecifier;
      if (propertyName && names.has((propertyName as Ast.Identifier).text)) names.add(name.text);
    }
    node.forEachChild(renamed);
  };
  visit(mod.sourceFile);
  return out;
}

/** Whether a member is declared out of the project (`current` of a ref). */
function foreignMember(mod: ModuleAnalysis, access: Ast.PropertyAccessExpression): boolean {
  const declared = symbolAt(mod, access.name)?.declarations ?? [];
  return !COUNTED.has(access.name.text) && declared.length > 0 && declared.every((each) => isExternalPath(each.path));
}

/** What a container says of how many values it has. */
const COUNTED: ReadonlySet<string> = new Set(['length', 'size']);

/** Whether an identifier names what is declared or written there, and is no reference: `const cache`, `{ cache: ... }`. */
function isNameOf(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const { parent } = node as { parent: Ast.Node };
  if (parent.kind === k.ShorthandPropertyAssignment) return false;
  return parent.kind !== k.PropertyAccessExpression && same((parent as Ast.VariableDeclaration).name as Ast.Node | undefined, node);
}
