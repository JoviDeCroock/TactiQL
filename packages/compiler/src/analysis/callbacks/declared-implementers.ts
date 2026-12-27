/**
 * Of the functions a call by a member may run by the shape of their holder alone (`memberImplementations`), those written
 * for that member: in a class that says it implements or extends the type that declares it, an object written where that
 * type is expected, or an assignment to it. Names such as `format` or `render` are given to one-method types all over an
 * app, whose shapes admit one another. A parameter that says only some fields does not tell them apart.
 */
import type { Member } from '../analysis-results.ts';
import type { FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isExternalPath } from '../builtins.ts';
import { keyOf } from '../../shared/node-keys.ts';
import { symbolAt, typeAt } from '../checker-access.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { unionMembers } from '../packages/row-types.ts';
import { calleeMember, skipOuter } from '../syntax-helpers.ts';
import { withoutNullish } from './expected-types.ts';

export function writtenFor(mod: ModuleAnalysis, callee: Ast.Node, shaped: readonly { readonly fn: FnNode; readonly at: Member }[]): FnNode[] {
  const member = calleeMember(mod, callee);
  if (member?.name === undefined) return shaped.map(({ fn }) => fn);
  const written = writtenAs(mod, member.name, symbolAt(mod, member.nameNode)?.declarations ?? []);
  const near = shaped.filter(({ at }) => written(at));
  // (None says so, `box.current = new Mine()` of a class that names no interface: any of them may be the one.)
  return (near.length ? near : shaped).map(({ fn }) => fn);
}

/**
 * The functions written for the member of a type that a function value's own type is declared at: for one the compiler does
 * not follow to where it is made (`const act = useStore((state) => state.act)` of `create<Store>()((set) => ({ act: ... }))`).
 */
export function writtenForItsType(mod: ModuleAnalysis, callee: Ast.Node): FnNode[] {
  const k = mod.kind;
  const found: FnNode[] = [];
  for (const { declaration } of mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, callee)))) {
    if (!declaration || isExternalPath(declaration.path) || declaration.path === mod.host.generatedPath) continue;
    let member: Ast.Node | undefined = declaration.resolve();
    while (member && [k.FunctionType, k.ParenthesizedType, k.UnionType].includes(member.kind)) member = member.parent;
    if (member?.kind !== k.PropertySignature && member?.kind !== k.MethodSignature) continue;
    const name = nameOfProperty(mod, (member as Ast.PropertyAssignment).name);
    if (name === undefined) continue;
    const written = writtenAs(mod, name, mod.facts.propertySymbol(typeAt(mod, member.parent!), name)?.declarations ?? []);
    // (Another module may start to write one: see `memberImplementations`.)
    mod.typeDispatched = true;
    const inTest = mod.host.testOnlyForDispatch(mod.file);
    for (const each of mod.host.membersNamed(name)) {
      if ((inTest || !mod.host.testOnlyForDispatch(each.holder.getSourceFile().fileName)) && written(each)) found.push(...mod.host.memberFunctions(each).fns);
    }
  }
  return found;
}

/** Whether a member of the project is written for one these declare, by the type of what holds it. */
function writtenAs(mod: ModuleAnalysis, name: string, declarations: readonly Sync.NodeHandle[]): (at: Member) => boolean {
  const k = mod.kind;
  const keysOf = (handles: readonly Sync.NodeHandle[]) => handles.filter((each) => !isExternalPath(each.path)).flatMap((each) => {
    const node = each.resolve();
    return node ? [keyOf(node)] : [];
  });
  const declared = new Set(keysOf(declarations));
  const same = (symbol: Sync.Symbol | undefined) => keysOf(symbol?.declarations ?? []).some((key) => declared.has(key));
  const ofType = (type: Sync.Type | undefined): boolean => !!type && unionMembers(mod, [withoutNullish(mod, type)]).some((each) => same(mod.facts.propertySymbol(each, name)));
  const ofClass = (owner: Ast.ClassLikeDeclaration, depth: number): boolean => {
    for (const { types } of owner.heritageClauses ?? []) {
      for (const each of types) {
        const type = typeAt(mod, each);
        if (ofType(type)) return true;
        // (A base class that has the method of its own, and implements the type.)
        const base = depth < 6 ? type.getSymbol()?.declarations[0]?.resolve() : undefined;
        if ((base?.kind === k.ClassDeclaration || base?.kind === k.ClassExpression) && ofClass(base as Ast.ClassLikeDeclaration, depth + 1)) return true;
      }
    }
    return false;
  };
  return (at) => {
    const holder = skipOuter(mod, at.holder);
    if (holder.kind === k.ClassDeclaration || holder.kind === k.ClassExpression) return ofClass(holder as Ast.ClassLikeDeclaration, 0);
    if (holder.kind === k.ObjectLiteralExpression && ofType(mod.checker.getContextualType(holder as Ast.Expression))) return true;
    // (`formats.format = show`, `Fmt.prototype.format = show`, an object of that type.)
    return ofType(typeAt(mod, holder));
  };
}
