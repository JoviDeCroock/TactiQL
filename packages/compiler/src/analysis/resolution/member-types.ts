/**
 * The member of a schema type or an object that a property access reads.
 */
import { type Target, type Value } from '../analysis-types.ts';
import { EMPTY } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { TracedValues } from './traced-values.ts';

export abstract class MemberTypes extends TracedValues {
  /** What a field read selects; nothing, already reported, when its arguments were rejected (in `Parameters`). */
  protected abstract fieldValue(targets: readonly Target[], access: Ast.Node): Value;

  /**
   * Reading a property of a value that is not typed as schema data: a member of an
   * object literal, a field of schema data typed structurally (`{ text: string }`, a
   * rest element, a copy), or a deeper part of a plain props parameter.
   */
  protected memberOf(base: Value, name: string, access: Ast.Node, receiver: Ast.Node | undefined): Value {
    const nodes = base.members?.get(name);
    if (nodes) return this.union(nodes);
    const lazy = base.lazy?.get(name);
    if (lazy) return lazy();
    // A property under a key the compiler cannot name may be this one.
    if (base.computed) {
      return this.mergeLost([...base.computed.map((member) => member.get()), this.memberOf({ ...base, computed: undefined }, name, access, receiver)]);
    }
    // A box of schema data (`Record<string, Todo[]>`, what `Object.groupBy` returns) has its own keys, whatever fields its items have: `groups.done`.
    // (`Pick<Todo, 'author'>` is not one: its `author` is the schema's field.)
    const box = !!receiver && (() => {
      const type = this.withoutNullish(this.typeAt(receiver));
      if (this.facts.direct(type).length || this.facts.isList(type) || !this.heldTypenames(type).length) return false;
      // (Nor a copy a library computes of the data, `mergeRight(todo, extra).text`: its keys are the data's.)
      const copied = this.skipOuter(receiver);
      if (copied.kind === this.kind.CallExpression && Array.isArray(this.libraryCopy(copied as Ast.CallExpression))) return false;
      const property = this.facts.propertySymbol(type, name);
      return !property?.declarations.some((handle) => handle.path === this.host.generatedPath);
    })();
    if (base.targets.length && !box && (name === '__typename' || this.schema.isFieldName(name))) {
      const typenames = [...new Set(base.targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))].sort();
      if (typenames.some((typename) => name === '__typename' || this.schema.field(typename, name)) && !(receiver && this.isListValue(receiver))) {
        return this.fieldValue(this.selectField(base.targets, typenames, name, access), access);
      }
    }
    if (base.param) return this.paramMember(base.param, name, access);
    if (base.open) return { targets: EMPTY.targets, why: `"${name}" may come from a spread the compiler cannot follow` };
    // A box a library made of schema data (`Object.groupBy(todos, ...).OPEN`): what it
    // holds under any name are the objects it was given.
    if (base.targets.length && !base.members && !base.lazy && receiver && !this.facts.direct(this.typeAt(receiver)).length) {
      const typenames = this.heldTypenames(this.typeAt(access));
      const targets = typenames.length ? this.compatible(base.targets, typenames) : [];
      if (targets.length) return { targets };
    }
    // Whatever made the object untraceable makes its properties so too.
    if (base.why && !base.targets.length && !base.members && !base.lazy) return { targets: EMPTY.targets, why: base.why };
    return EMPTY;
  }

  protected isListValue(node: Ast.Node): boolean {
    const type = this.checker.getNonNullableType(this.typeAt(node));
    return this.facts.isList(type);
  }

  /**
   * The class `new` is given under another name in a `const` of this file, as written: `const B = Bag` (what `Bag` names),
   * `const { Bag: B } = await import('qalib')` (the module's member). `symbol` itself where it is no such name: one of
   * several (`flag ? Bag : Mine`), a `let`, one whose annotation says another class than it is set to.
   */
  protected namedClass(expression: Ast.Node, symbol: Sync.Symbol | undefined): Sync.Symbol | undefined {
    const k = this.kind;
    let at = this.skipOuter(expression);
    for (let step = 0; step < 4 && symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Variable && at.kind === k.Identifier; step++) {
      const local = this.declarationOf(at);
      const bound = local && (local.kind === k.VariableDeclaration || local.kind === k.BindingElement) ? (local as Ast.VariableDeclaration | Ast.BindingElement).name : undefined;
      if (!local || !bound || local.getSourceFile().fileName !== this.file || !this.isConstName(bound)) return symbol;
      let named: Sync.Symbol | undefined;
      if (local.kind === k.VariableDeclaration && (local as Ast.VariableDeclaration).initializer) {
        at = this.skipOuter((local as Ast.VariableDeclaration).initializer!);
        if (at.kind !== k.Identifier && at.kind !== k.PropertyAccessExpression) return symbol;
        named = this.symbolAt(this.nameNodeOf(at) ?? at);
      } else if (local.kind === k.BindingElement && local.parent?.kind === k.ObjectBindingPattern && !(local as Ast.BindingElement).dotDotDotToken &&
          local.parent.parent?.kind === k.VariableDeclaration && (local.parent.parent as Ast.VariableDeclaration).initializer) {
        const property: Ast.Node | undefined = (local as Ast.BindingElement).propertyName ?? (local as Ast.BindingElement).name;
        const key = property?.kind === k.Identifier ? (property as Ast.Identifier).text : undefined;
        if (!property || !key) return symbol;
        named = this.checker.getPropertyOfType(this.typeAt((local.parent.parent as Ast.VariableDeclaration).initializer!), key);
        at = property;
      } else return symbol;
      if (!named) return symbol;
      symbol = named.flags & this.host.backend.sync.SymbolFlags.Alias ? this.facts.aliased(named) : named;
    }
    return symbol;
  }
}
