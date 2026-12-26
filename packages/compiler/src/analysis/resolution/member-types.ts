/**
 * The member of a schema type or an object that a property access reads.
 */
import { type Value } from '../analysis-types.ts';
import { EMPTY } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { mergeLost, union } from './traced-values.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { declarationOf, nameNodeOf, symbolAt, typeAt } from '../checker-access.ts';
import { heldTypenames } from './loose-values.ts';
import { skipOuter } from '../syntax-helpers.ts';
import { libraryCopy } from '../callbacks/whole-reads.ts';
import { fieldValue } from '../bindings/parameters.ts';
import { selectField } from '../selections.ts';
import { paramMember } from './untraced-reasons.ts';
import { compatible } from './lost-reads.ts';
import { isConstName } from '../bindings/assignments.ts';

/**
 * Reading a property of a value that is not typed as schema data: a member of an
 * object literal, a field of schema data typed structurally (`{ text: string }`, a
 * rest element, a copy), or a deeper part of a plain props parameter.
 */
export function memberOf(mod: ModuleAnalysis, base: Value, name: string, access: Ast.Node, receiver: Ast.Node | undefined): Value {
  const nodes = base.members?.get(name);
  if (nodes) return union(mod, nodes);
  const lazy = base.lazy?.get(name);
  if (lazy) return lazy();
  // A property under a key the compiler cannot name may be this one.
  if (base.computed) {
    return mergeLost(mod, [...base.computed.map((member) => member.get()), memberOf(mod, { ...base, computed: undefined }, name, access, receiver)]);
  }
  // A box of schema data (`Record<string, Todo[]>`, what `Object.groupBy` returns) has its own keys, whatever fields its items have: `groups.done`.
  // (`Pick<Todo, 'author'>` is not one: its `author` is the schema's field.)
  const box = !!receiver && (() => {
    const type = withoutNullish(mod, typeAt(mod, receiver));
    if (mod.facts.direct(type).length || mod.facts.isList(type) || !heldTypenames(mod, type).length) return false;
    // (Nor a copy a library computes of the data, `mergeRight(todo, extra).text`: its keys are the data's.)
    const copied = skipOuter(mod, receiver);
    if (copied.kind === mod.kind.CallExpression && Array.isArray(libraryCopy(mod, copied as Ast.CallExpression))) return false;
    const property = mod.facts.propertySymbol(type, name);
    return !property?.declarations.some((handle) => handle.path === mod.host.generatedPath);
  })();
  if (base.targets.length && !box && (name === '__typename' || mod.schema.isFieldName(name))) {
    const typenames = [...new Set(base.targets.flatMap((target) => mod.schema.possibleTypes(target.set.type)))].sort();
    if (typenames.some((typename) => name === '__typename' || mod.schema.field(typename, name)) && !(receiver && isListValue(mod, receiver))) {
      return fieldValue(mod, selectField(mod, base.targets, typenames, name, access), access);
    }
  }
  if (base.param) return paramMember(mod, base.param, name, access);
  if (base.open) return { targets: EMPTY.targets, why: `"${name}" may come from an object spread where this one is made, which the compiler does not follow: read "${name}" of that object itself (\`props.${name}\`)` };
  // A box a library made of schema data (`Object.groupBy(todos, ...).OPEN`): what it
  // holds under any name are the objects it was given.
  // (Also where names were written beside it, `{ ...byId, extra }`: this is none of those.)
  if (base.targets.length && receiver && !mod.facts.direct(typeAt(mod, receiver)).length) {
    const typenames = heldTypenames(mod, typeAt(mod, access));
    const targets = typenames.length ? compatible(mod, base.targets, typenames) : [];
    if (targets.length) return { targets };
  }
  // Whatever made the object untraceable makes its properties so too.
  if (base.why && !base.targets.length && !base.members && !base.lazy) return { targets: EMPTY.targets, why: base.why };
  return EMPTY;
}

export function isListValue(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const type = mod.checker.getNonNullableType(typeAt(mod, node));
  return mod.facts.isList(type);
}

/**
 * The class `new` is given under another name in a `const` of this file, as written: `const B = Bag` (what `Bag` names),
 * `const { Bag: B } = await import('qalib')` (the module's member). `symbol` itself where it is no such name: one of
 * several (`flag ? Bag : Mine`), a `let`, one whose annotation says another class than it is set to.
 */
export function namedClass(mod: ModuleAnalysis, expression: Ast.Node, symbol: Sync.Symbol | undefined): Sync.Symbol | undefined {
  const k = mod.kind;
  let at = skipOuter(mod, expression);
  for (let step = 0; step < 4 && symbol && symbol.flags & mod.host.backend.sync.SymbolFlags.Variable && at.kind === k.Identifier; step++) {
    const local = declarationOf(mod, at);
    const bound = local && (local.kind === k.VariableDeclaration || local.kind === k.BindingElement) ? (local as Ast.VariableDeclaration | Ast.BindingElement).name : undefined;
    if (!local || !bound || local.getSourceFile().fileName !== mod.file || !isConstName(mod, bound)) return symbol;
    let named: Sync.Symbol | undefined;
    if (local.kind === k.VariableDeclaration && (local as Ast.VariableDeclaration).initializer) {
      at = skipOuter(mod, (local as Ast.VariableDeclaration).initializer!);
      if (at.kind !== k.Identifier && at.kind !== k.PropertyAccessExpression) return symbol;
      named = symbolAt(mod, nameNodeOf(mod, at) ?? at);
    } else if (local.kind === k.BindingElement && local.parent?.kind === k.ObjectBindingPattern && !(local as Ast.BindingElement).dotDotDotToken &&
        local.parent.parent?.kind === k.VariableDeclaration && (local.parent.parent as Ast.VariableDeclaration).initializer) {
      const property: Ast.Node | undefined = (local as Ast.BindingElement).propertyName ?? (local as Ast.BindingElement).name;
      const key = property?.kind === k.Identifier ? (property as Ast.Identifier).text : undefined;
      if (!property || !key) return symbol;
      named = mod.checker.getPropertyOfType(typeAt(mod, (local.parent.parent as Ast.VariableDeclaration).initializer!), key);
      at = property;
    } else return symbol;
    if (!named) return symbol;
    symbol = named.flags & mod.host.backend.sync.SymbolFlags.Alias ? mod.facts.aliased(named) : named;
  }
  return symbol;
}

