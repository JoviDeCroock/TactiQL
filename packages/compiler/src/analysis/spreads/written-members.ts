/**
 * A member of an object a `const` holds, given another value through something other than the object's own name:
 * `held.registry.text = render`, `(() => registry)().text = render`.
 */
import type { Member } from '../analysis-results.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { same } from '../../shared/node-keys.ts';
import { ANY_MEMBER } from '../analyze-tables.ts';
import { membersNamed } from '../callbacks/member-writes.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { declarationOf, typeAt } from '../checker-access.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isLoose } from '../packages/selected-types.ts';
import { isWithin } from '../resolution/kept-data.ts';
import { calleeMember, isFunctionBoundary, skipOuter } from '../syntax-helpers.ts';
import { placesWritten } from '../written-places.ts';
import { listWrite } from './list-writes.ts';
import { namesOf } from './variable-names.ts';

/**
 * Whether code may put another function at `name` of the object a `const` of this module holds, where `assignedWrite` finds
 * no write on a path from its names. Two things together: the object is used in a way the compiler does not follow (in
 * another object, returned: `listWrite`), and the project writes a member of that name onto something that may
 * be this object by its type. In another module the type has to have the very member, from the same declaration: one that
 * only looks alike is some other object's. A write onto another object by its own name is not one.
 */
export function memberWrittenElsewhere(mod: ModuleAnalysis, variable: Ast.VariableDeclaration, name: string): boolean {
  // (`roots: { query: 'Query' }`: no function goes there.)
  const kept = mod.facts.propertyType(withoutNullish(mod, typeAt(mod, variable.name)), name);
  if (kept && !takesFunction(mod, kept)) return false;
  const own = functionWrites(mod, variable, [...membersNamed(mod, name), ...membersNamed(mod, ANY_MEMBER), ...mod.computedWrites]);
  // `this.text = other` in a method of the object.
  if (takesObject(mod, variable, own.filter((entry) => skipOuter(mod, entry.holder).kind === mod.kind.ThisKeyword && isWithin(mod, entry.member, variable.initializer!)))) return true;
  // (Any module may be given it, also one this module does not import. The writes first: most members are written nowhere,
  // and following an object through the code that is given it asks the checker much.)
  const others = functionWrites(mod, variable, [...mod.host.membersNamed(name), ...mod.host.membersNamed(ANY_MEMBER)].filter((entry) => entry.member.getSourceFile().fileName !== mod.file));
  if (!own.length && !others.length) return false;
  // (Exported, what other modules do with it is asked already: see `heldValues`.)
  const use = listWrite(mod, variable);
  // (`export default { registry }`: read here, and in any module that imports it.)
  if (!use && !namesOf(mod, variable)?.some((each) => each.parent?.kind !== mod.kind.ExportAssignment && isInDefaultExport(mod, each))) return false;
  // The use is the write: `held.registry.text = render`, also in the function of another module it is given to.
  if (use && placesWritten(mod, use).some((place) => calleeMember(mod, place)?.name === name)) return true;
  if (takesObject(mod, variable, own)) return true;
  mod.typeDispatched = true;
  const declared = (of: Sync.Type) => mod.facts.propertySymbol(of, name)?.declarations.map((handle) => handle.resolve()) ?? [];
  const members = others.length ? declared(withoutNullish(mod, typeAt(mod, variable.name))) : [];
  return others.some((entry) => {
    const holder = holderOf(mod, entry);
    return !isLoose(mod, holder) && declared(holder).some((each) => each && members.some((member) => same(member, each)));
  });
}

/** Whether a node is part of what a module exports as its default. */
function isInDefaultExport(mod: ModuleAnalysis, node: Ast.Node): boolean {
  let at: Ast.Node | undefined = node;
  while (at && !isFunctionBoundary(mod, at) && at.kind !== mod.kind.ExportAssignment) at = at.parent;
  return at?.kind === mod.kind.ExportAssignment;
}

/** Whether something of a type may be a function code calls: by its signatures, as `Function`, or of a type that does not say. */
function takesFunction(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const parts = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  const unsaid = TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.TypeParameter;
  return mod.facts.callSignaturesOf(type).length > 0 || parts.some((part) => !!(part.flags & unsaid) || part.getSymbol()?.name === 'Function');
}

/** Those of these that write a function, or what may be one, onto something that is not another object by its own name. */
function functionWrites(mod: ModuleAnalysis, variable: Ast.VariableDeclaration, entries: readonly Member[]): Member[] {
  const k = mod.kind;
  return entries.filter(({ member, holder, value, builtin }) => {
    if (member.kind !== k.PropertyAccessExpression && member.kind !== k.ElementAccessExpression && member.kind !== k.CallExpression) return false;
    if (builtin?.() === false) return false;
    const target = skipOuter(mod, holder);
    const declared = target.kind === k.Identifier ? declarationOf(mod, target) : undefined;
    const made = declared?.kind === k.VariableDeclaration && !same(declared, variable) && (declared as Ast.VariableDeclaration).initializer &&
      skipOuter(mod, (declared as Ast.VariableDeclaration).initializer!);
    if (made && (made.kind === k.ObjectLiteralExpression || made.kind === k.NewExpression)) return false;
    // (`count = 0`: no function to run.)
    return !value || mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, value))).length > 0;
  });
}

/** The type of what a member is written onto. */
function holderOf(mod: ModuleAnalysis, { holder }: Member): Sync.Type {
  return withoutNullish(mod, typeAt(mod, skipOuter(mod, holder)));
}

/** Whether one of these is written onto a value that may be the object a `const` holds, by its type. */
function takesObject(mod: ModuleAnalysis, variable: Ast.VariableDeclaration, entries: readonly Member[]): boolean {
  if (!entries.length) return false;
  const type = withoutNullish(mod, typeAt(mod, variable.name));
  return mod.host.batch(entries.map((entry) => mod.checker.isTypeAssignableTo.gen(type, holderOf(mod, entry)))).includes(true);
}
