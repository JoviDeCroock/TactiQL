/**
 * What a variable or a name of a pattern holds, all its writes counted.
 */
import type { FnNode, Value, Write } from '../analysis-types.ts';
import { dedupeTargets } from '../analyze-functions.ts';
import { CYCLE, EMPTY, REPORTED } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { ITEM_CALLBACKS } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { Parameters } from './parameters.ts';

export abstract class Variables extends Parameters {
  /** A binding's value together with every value it is assigned later. */
  protected withWrites(value: Value, name: Ast.Identifier, writes: readonly Write[]): Value {
    const label = name.text;
    if (value.param) {
      return { targets: EMPTY.targets, why: name.parent?.kind === this.kind.Parameter ? `"${label}" is a parameter that is assigned to, so it does not hold what callers pass`
        : `"${label}" is set again (line ${this.lineOf(writes[0]!.kind === 'element' ? writes[0]!.source : writes[0]!.kind === 'member' ? writes[0]!.at : writes[0]!.node)}), so it may not hold what callers pass. Give each value a const of its own` };
    }
    const targets = [...value.targets];
    // Assigned what it held before and more (`list = list.concat(todos)`): resolved again from inside that.
    let cyclic = false;
    for (const write of writes) {
      let written: Value;
      let node: Ast.Node;
      const { unknownYet } = this;
      switch (write.kind) {
        case 'other':
          continue;
        case 'opaque':
          return {
            targets: EMPTY.targets,
            why: `"${label}" is assigned at line ${this.lineOf(write.node)} in a way the compiler cannot follow; assign it with "${label} = value" instead`,
          };
        case 'value':
          node = write.node;
          written = this.resolve(write.node);
          break;
        case 'element':
          node = write.source;
          written = { targets: this.resolve(write.source).targets };
          break;
        case 'member':
          node = write.at;
          written = this.resolveMember(write.at, write.source, write.name);
          break;
      }
      // Made of a binding nothing is known of yet (`rows = rows.map((row) => ({ ...row, text }))`): known in the next round.
      if (this.unknownYet !== unknownYet && !written.targets.length) written = CYCLE;
      if (written !== CYCLE && !written.targets.length && (this.carriedAt(node).length || this.isLooseWhy(written.why))) {
        return {
          targets: EMPTY.targets,
          why: written.why ?? `"${label}" is assigned at line ${this.lineOf(node)} a value that cannot be traced`,
        };
      }
      if (written === CYCLE) cyclic = true;
      targets.push(...written.targets);
    }
    return targets.length ? { targets: dedupeTargets(targets) } : cyclic && !value.why ? CYCLE : EMPTY;
  }

  protected resolveVariable(declaration: Ast.VariableDeclaration): Value {
    if (declaration.initializer) return this.resolve(declaration.initializer);
    // `for (const todo of todos)`
    const statement = declaration.parent?.parent;
    if (statement && statement.kind === this.kind.ForOfStatement) {
      const list = this.resolve((statement as Ast.ForOfStatement).expression);
      // The pages of a feed: each page keeps the members the page function returns.
      if (list !== CYCLE && list.page) return list;
      // What is iterated is reported already (a definition passed without its name): its elements say nothing more.
      if (list !== CYCLE && list.why === REPORTED && !list.targets.length) return list;
      // Data a container gives back typed loosely (`for (const key of m.keys())` of a `Map<object, number>`): why.
      if (list !== CYCLE && !list.targets.length && this.isLooseWhy(list.why)) return { targets: EMPTY.targets, why: list.why };
      // An item of a list a generic function is given: what its caller passes.
      if (list.param && !list.targets.length && !list.members && !list.lazy) return { targets: EMPTY.targets, param: list.param };
      return { targets: list.targets };
    }
    return EMPTY;
  }

  /**
   * An item (or a Map's key) an item callback of a list, Map or Set is handed (`m.forEach((value, key) => ...)`), typed so
   * that it says nothing of it (`object`, `unknown`), where the code put schema data in: what is read of it by a field's
   * name says why (see `heldLoosely`). Undefined for any other parameter.
   */
  protected itemTypedLoosely(fn: FnNode, parameter: Ast.ParameterDeclaration): Value | undefined {
    const k = this.kind;
    let at: Ast.Node = fn;
    while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
    const call = at.parent;
    if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], at)) return undefined;
    const member = this.calleeMember((call as Ast.CallExpression).expression);
    if (!member?.name || !ITEM_CALLBACKS.has(member.name)) return undefined;
    const index = fn.parameters.indexOf(parameter);
    if (index !== 0 && index !== 1) return undefined;
    if (!this.saysNothing(this.withoutNullish(this.typeAt(parameter)))) return undefined;
    if (index === 1 && !/^(Readonly)?(Map|Set)$/.test(this.withoutNullish(this.typeAt(member.receiver)).getSymbol()?.name ?? '')) return undefined;
    const held = this.resolve(member.receiver);
    if (held === CYCLE) return undefined;
    if (!held.targets.length) return this.isLooseWhy(held.why) ? { targets: EMPTY.targets, why: held.why } : undefined;
    const typenames = [...new Set(held.targets.map((target) => target.set.type))].join(' | ');
    return { targets: EMPTY.targets, why: this.looseWhy(`"${this.shortText((call as Ast.CallExpression).expression)}" hands "${this.text(parameter.name)}" ` +
      `the ${typenames} data put into "${this.shortText(member.receiver)}" typed ${this.checker.typeToString(this.typeAt(parameter))}, which says nothing of ` +
      `what is read of it (type what it holds as ${typenames})`, this.shortText(member.receiver)) };
  }

  protected resolveBindingElement(element: Ast.BindingElement): Value {
    const key = `binding:${keyOf(element)}`;
    const known = this.values.get(key);
    if (known) return known;
    const cycles = this.cycles;
    const value = this.resolveBindingElementUncached(element);
    // (Not while a state or a binding it depends on is worked out: what it found is incomplete, see `resolve`.)
    if (this.cycles === cycles || (!this.statesResolving.size && !this.inRounds)) this.values.set(key, value);
    return value;
  }

  private resolveBindingElementUncached(element: Ast.BindingElement): Value {
    const k = this.kind;
    const pattern = element.parent;
    const owner = pattern.parent;
    // `const [selected, setSelected] = useState<Todo | null>(null)`: one more name for what it is given.
    // `const [state, dispatch] = useReducer(reducer, initial)`: what the first state and the reducer's returns hold.
    const held = pattern.kind === k.ArrayBindingPattern && owner.kind === k.VariableDeclaration ? this.heldState(element) ?? this.heldReducer(element) : undefined;
    if (held) return held;
    // The state of a `useReducer` it does not follow, holding data: what the reducer returns may be any query's, whatever
    // the first state holds (which is all the library's result would say, see `libraryResult`).
    if (pattern.kind === k.ArrayBindingPattern && owner.kind === k.VariableDeclaration && same((pattern as Ast.ArrayBindingPattern).elements[0], element) &&
        element.name?.kind === k.Identifier) {
      const made = (owner as Ast.VariableDeclaration).initializer && this.skipOuter((owner as Ast.VariableDeclaration).initializer!);
      if (made?.kind === k.CallExpression && this.hookName((made as Ast.CallExpression).expression) === 'useReducer' && this.isExternalCall(made as Ast.CallExpression) &&
          (this.carriedAt(element.name).length || this.typeHolds(this.typeAt(element.name)))) {
        return { targets: EMPTY.targets, why: this.acrossRenders('"useReducer"') };
      }
    }
    let source: Value;
    if (owner.kind === k.VariableDeclaration) source = this.resolveVariable(owner as Ast.VariableDeclaration);
    else if (owner.kind === k.Parameter) source = this.resolveParameter(owner as Ast.ParameterDeclaration);
    else if (owner.kind === k.BindingElement) source = this.resolveBindingElement(owner as Ast.BindingElement);
    else return EMPTY;

    // Array patterns and rest elements keep reading from the same selection; the rest
    // of an object is the same object as far as reads go.
    if (pattern.kind === k.ArrayBindingPattern) {
      // A tuple kept by position (see the array literal in `resolveUncached`): the element at this one.
      const position = element.dotDotDotToken ? undefined : String((pattern as Ast.ArrayBindingPattern).elements.indexOf(element));
      if (position && !source.targets.length && (source.members?.has(position) || source.lazy?.has(position))) {
        return this.memberOf(source, position, element.name ?? element, undefined);
      }
      // A feed in a tuple (`const [feed, remove] = useFeed(user)`), or a list of pages: each element may be it.
      if (source.page || source.feed || source.lazy?.has('pages')) return source;
      // The first items of a list a generic function is given: what its caller passes. (Not `const [held] = useState(items)`: a state.)
      const from = owner.kind === k.VariableDeclaration && (owner as Ast.VariableDeclaration).initializer;
      if (source.param && !source.targets.length && !source.members && !source.lazy && !element.initializer &&
          from && this.skipOuter(from).kind !== k.CallExpression) return { targets: EMPTY.targets, param: source.param };
      return source.targets.length || !source.why ? { targets: source.targets } : { targets: EMPTY.targets, why: source.why };
    }
    if (element.dotDotDotToken) return source;

    const typenames = this.facts.direct(this.typeAt(pattern));
    const property = element.propertyName;
    if (property && property.kind === k.ComputedPropertyName && typenames.length) {
      const keys = this.keysOf((property as Ast.ComputedPropertyName).expression, element);
      return keys ? this.unionValues(keys.map((key) => this.bindingMember(element, source, typenames, key))) : EMPTY;
    }
    const name = this.nameOfProperty(property ?? element.name);
    if (name === undefined) return EMPTY;
    if (typenames.length) return this.bindingMember(element, source, typenames, name);
    // The pattern stands for the object it takes apart: a box a library made of schema data is read through it.
    const member = this.memberOf(source, name, element.name ?? element, source.targets.length && !source.members && !source.lazy ? pattern : undefined);
    // `{ edges = cached }: { edges?: readonly T[] }` in a generic function: what its caller passes, or a default nothing follows.
    const other = member.param && !member.targets.length && this.inGeneric(element) ? element.initializer : undefined;
    if (other && !this.isEmptyLiteral(other) && !this.isNullish(other) && !this.primitiveOnly(other)) {
      return { targets: EMPTY.targets, why: `"${name}" may be its default, "${this.shortText(other)}", and the compiler follows only what the caller passes. Take the default out, and pass that value where it is needed` };
    }
    return member;
  }
}
