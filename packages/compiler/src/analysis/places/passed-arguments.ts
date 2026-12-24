/**
 * Arguments a caller passes that a fragment's fields use (`classifyPassed`): constant, a variable, or unknown.
 */
import type { Edit, Entry } from '../analysis-results.ts';
import type { AmbientValueRead, CallLike, FnNode, OperationMeta, PropertyEntry, StaleWrite, WriteRule } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { passedValueKey, type AmbientValue, type ArgSlot, type FragmentIR, type PassedValue, type PassedValues, type RootIR } from '../../ir.ts';
import { truthy } from '../../shared/literal.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { FragmentGuards } from './fragment-guards.ts';

export abstract class PassedArguments extends FragmentGuards {
  private passedCache = new Map<string, PassedValues>();
  /** The elements that may reach a clone, by where they start (see `PassedValues.leaves`). */
  protected readonly leaving = new Map<number, Ast.Node>();
  /** Consumer fragments of what a function of the module that starts a query returns. */
  protected callConsumers = new Set<FragmentIR>();
  /** An ambient value as an operation computes it where it starts, and where it is read (see `AmbientValue`) (in `ArgumentSites`). */
  protected abstract ambientSource(_root: FragmentIR, read: AmbientValueRead, expression: Ast.Node, hint: string, expr?: string): Omit<AmbientValue, 'name' | 'type'>;
  /** Source text of an expression evaluated where a page's variables are computed (in `PageParameters`). */
  protected abstract hoistText(expression: Ast.Node): string;
  /** Edits that rename the names a page parameter binds within a range (see `pageParamText`) (in `PageParameters`). */
  protected abstract pageParamEdits(root: Ast.Node): Edit[];
  /** The first binding in an expression that is assigned after it is declared, if any (in `Assignments`). */
  protected abstract reassignedBinding(expression: Ast.Node): Ast.Identifier | undefined;
  /** The first of the statements run between the query start and a read (see `guardsOnPath`) that may throw (see `codeMayThrow`) (in `QuietCode`). */
  protected abstract throwingCallIn(statements: readonly Ast.Node[]): Ast.Node | undefined;
  /** Whether evaluating an expression can throw other than by reading a property of null or undefined (see `codeMayThrow`) (in `PureCalls`). */
  protected abstract throwsOtherwise(expression: Ast.Node): boolean;
  /** The first part of a value passed on that no query can compute where it starts, when the value has others; undefined when it is all of it or the compiler cannot tell (in `ArgumentSites`). */
  protected abstract unknownPart(expression: Ast.Node, fn: FnNode | undefined): string | undefined;
  /** The name of the variable an argument value becomes: that of the expression when it is a plain name or member (`continent`, `props.continent`, a signal's `.value`), else the path of input fields it is written at (`filter_continent_eq`) (in `ArgumentSites`). */
  protected abstract variableHint(expression: Ast.Node, path: readonly string[]): string;
  /** A write that changes, between the start of the query and the read, what a hoisted expression reads (in `StaleWrites`). */
  protected abstract writtenAfter(expression: Ast.Node, meta: OperationMeta, rule: WriteRule): StaleWrite | undefined;

  /**
   * Source text of a value hoisted to where the query starts that does not throw
   * there, though the code passing it may only run behind a guard (`p && <C s={p.s} />`):
   * member accesses on a base that may be nullish by its declared type become
   * optional. Wherever the original does not throw, both evaluate the same. Undefined
   * when the expression can throw in another way (see `throwsOtherwise`), unless
   * `otherwise` says the caller keeps it from running where it would.
   */
  protected totalText(expression: Ast.Node, tested: ReadonlySet<string> = new Set(), otherwise = false): string | undefined {
    const k = this.kind;
    if (!otherwise && this.throwsOtherwise(expression)) return undefined;
    const edits: Edit[] = [];
    const known = new Set(tested);
    let throws = false;
    const visit = (node: Ast.Node) => {
      if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        visit(binary.left);
        // `a && a.b`: the right operand only runs once the left one held.
        const added = operator === k.AmpersandAmpersandToken ? [...this.testedReferences(binary.left)].filter((ref) => !known.has(ref)) : [];
        for (const ref of added) known.add(ref);
        visit(binary.right);
        for (const ref of added) known.delete(ref);
        return;
      }
      node.forEachChild(visit);
      if (node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return;
      const access = node as Ast.PropertyAccessExpression;
      const base = access.expression;
      const shortened = edits.some((edit) => edit.start >= base.pos && edit.end <= base.end);
      if (!shortened && (!this.mayBeNullish(base) || known.has(this.referenceText(base)))) return;
      const at = this.tokenAfter(base.end, node.kind === k.PropertyAccessExpression ? '.' : '[');
      if (at === undefined) {
        throws = true;
        return;
      }
      if (access.questionDotToken) return;
      edits.push(node.kind === k.PropertyAccessExpression ? { start: at, end: at, text: '?' } : { start: at, end: at, text: '?.' });
    };
    visit(expression);
    if (throws) return undefined;
    return this.textWithEdits(expression.getStart(this.sourceFile), expression.end, [...edits, ...this.pageParamEdits(expression)]);
  }

  /** References an expression being truthy proves present: `a` and `a.b` in `a && a.b`. */
  protected testedReferences(expression: Ast.Node): Set<string> {
    const k = this.kind;
    const out = new Set<string>();
    const visit = (node: Ast.Node) => {
      node = this.skipOuter(node);
      if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.AmpersandAmpersandToken) {
        visit((node as Ast.BinaryExpression).left);
        visit((node as Ast.BinaryExpression).right);
      } else if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
        out.add(this.referenceText(node));
      }
    };
    visit(expression);
    return out;
  }

  /** Position of `char` after `from`, past whitespace and comments only. */
  private tokenAfter(from: number, char: string): number | undefined {
    const text = this.sourceFile.text;
    let at = from;
    while (at < text.length) {
      if (/\s/.test(text[at]!)) at++;
      else if (text.startsWith('//', at)) at = text.indexOf('\n', at) < 0 ? text.length : text.indexOf('\n', at);
      else if (text.startsWith('/*', at)) at = text.indexOf('*/', at) < 0 ? text.length : text.indexOf('*/', at) + 2;
      else if (text.startsWith('?.', at)) return at + 1;
      else return text[at] === char ? at : undefined;
    }
    return undefined;
  }

  /** "null", "undefined" or "null or undefined": what a type allows of them, or undefined for neither. */
  protected nullishPart(type: Sync.Type): string | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const isNull = members.some((member) => !!(member.flags & TypeFlags.Null));
    const isUndefined = members.some((member) => !!(member.flags & (TypeFlags.Undefined | TypeFlags.Void)));
    return isNull && isUndefined ? 'null or undefined' : isNull ? 'null' : isUndefined ? 'undefined' : undefined;
  }

  /** Whether an expression may be null or undefined by the types it is declared with. */
  protected mayBeNullish(expression: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const k = this.kind;
    // Each side as it is declared: `big ? paging : SMALL` is nullish where `paging` is.
    const node = this.skipOuter(expression);
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      return this.mayBeNullish(conditional.whenTrue) || this.mayBeNullish(conditional.whenFalse);
    }
    if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.QuestionQuestionToken) {
      return this.mayBeNullish((node as Ast.BinaryExpression).right);
    }
    // `big && { offset: 1 }`: the left when it is falsy.
    if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.AmpersandAmpersandToken) {
      return this.mayBeNullish((node as Ast.BinaryExpression).left) || this.mayBeNullish((node as Ast.BinaryExpression).right);
    }
    const type = this.declaredType(expression);
    if (!type) return true;
    const nullish = TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void | TypeFlags.Any | TypeFlags.Unknown;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => !!(member.flags & (nullish | TypeFlags.TypeParameter)));
  }

  /** The type an expression has before narrowing: guards do not hold where the query starts. */
  protected declaredType(expression: Ast.Node): Sync.Type | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier) {
      const symbol = this.symbolAt(node);
      return symbol && this.checker.getTypeOfSymbol(symbol);
    }
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      const base = this.declaredType(access.expression);
      return base && this.facts.propertyType(this.checker.getNonNullableType(base), access.name.text);
    }
    if (node.kind === k.ElementAccessExpression) return undefined;
    return this.typeAt(node);
  }

  /** Classifies what a caller passes for one slot, in the caller's own root. */
  private classifyPassed(
    expression: Ast.Node,
    root: RootIR,
    timely: boolean,
    context?: { when: string | undefined; unsure: boolean; unmodeled: boolean; before?: Ast.Node[] },
  ): PassedValue | undefined {
    const node = this.skipOuter(expression);
    const literal = this.literalOf(node);
    if (literal) return literal.value === undefined ? undefined : { kind: 'literal', value: literal.value };
    if (root.kind === 'operation') {
      // Before `canHoist`, which rules out reassigned bindings too but says less.
      if (this.reassignedBinding(node) || this.writtenAfter(node, this.operationMeta.get(root)!, 'argument')) return this.unknownPassed('written', node);
      if (!this.canHoist(node, root)) return { ...this.unknownPassed('late', node), from: this.lateFrom(node) };
      // A value that can throw other than on a missing object only runs where its guards hold.
      const otherwise = this.throwsOtherwise(node);
      const total = this.totalText(node, new Set(), true);
      if (total === undefined || (otherwise && (!context || context.unsure || context.unmodeled || this.throwingCallIn(context.before ?? [])))) {
        return this.unknownPassed('throws', node);
      }
      const expr = otherwise && context?.when ? `${context.when} ? ${/^[\w$.?]+$/.test(total) ? total : `(${total})`} : undefined` : total;
      const text = this.text(node);
      const plain = this.hoistText(node);
      const hint = /^[\w$.]+$/.test(text) ? text.split('.').pop() : undefined;
      let when = context?.when;
      // A value that may be missing where the query starts although no guard on the way
      // says so was narrowed by something else (an early exit): it is only used where
      // it is there.
      if (when === undefined && !context?.unsure && (expr !== plain || this.mayBeNullish(node))) {
        when = `${/^[\w$.?]+$/.test(expr) ? expr : `(${expr})`} != null`;
      }
      return { kind: 'hoist', expr, hint, timely, when, unsure: context?.unsure ?? false };
    }
    const fn = this.fragmentFns.get(root);
    const param = fn && this.slotOf(node, fn);
    if (!param) {
      // A value every query can compute for itself, as when the child reads it (but a context, which a definition cannot read):
      // in a reader of a live query, a signal's value, which the live query computes where it runs, as for a field it reads directly.
      const definition = this.definitionConsumers.has(root) ? this.consumers.get(root) : undefined;
      const ambient = this.ambientOf(node);
      if (ambient && !('fail' in ambient) && !(definition !== undefined && ambient.contexts.length)) {
        // A write before it here is reported at the write; the value still binds the argument.
        this.ambientWritten(node, root as FragmentIR);
        return { kind: 'ambient', value: this.ambientSource(root as FragmentIR, ambient, node, this.variableHint(node, [])) };
      }
      // Anything else read in a live query's reader: only what the live query can compute where it runs is known.
      const live = this.liveReaders.get(root as FragmentIR);
      if (live) return { ...this.unknownPassed('local', node), live } as PassedValue;
      // An object literal written here (`options={{ size: CFG.size }}`): each member, followed into the child's destructuring.
      const object = this.passedObject(node, root, timely, context);
      if (object) return object;
      // Read from what a definition returns: its query starts with the definition's argument and nothing else.
      if (definition !== undefined) return { ...this.unknownPassed('definition', node), definition };
      // Computed from this function's own props (`n={count + 1}`): computed again by whoever spreads it.
      const over = fn ? this.computedOver(fn, node) : undefined;
      if (over && 'computed' in over) return { kind: 'computed', computed: over.computed, timely };
      const part = this.unknownPart(node, fn);
      const startsIn = this.callConsumers.has(root as FragmentIR) ? this.consumers.get(root as FragmentIR) : undefined;
      return { ...this.unknownPassed('local', node), ...(part ? { part } : {}), ...(startsIn ? { startsIn } : {}) };
    }
    const slot: ArgSlot = { index: param.index, path: param.path };
    return { kind: 'slot', slot, label: this.slotLabel(param), defaults: this.defaultsOf(node, param), timely };
  }

  /**
   * An object literal passed in a fragment root, as its members (see `PassedValue`), when
   * each has a plain name and none is a spread, a method or an accessor.
   */
  private passedObject(
    node: Ast.Node,
    root: RootIR,
    timely: boolean,
    context: Parameters<ModuleAnalysis['classifyPassed']>[3],
  ): PassedValue | undefined {
    const k = this.kind;
    if (node.kind !== k.ObjectLiteralExpression) return undefined;
    const members: [string, PassedValue][] = [];
    for (const property of (node as Ast.ObjectLiteralExpression).properties) {
      if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return undefined;
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) return undefined;
      const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name;
      const passed = this.classifyPassed(value, root, timely, context);
      const at = members.findIndex(([other]) => other === name);
      if (at >= 0) members.splice(at, 1);
      // `undefined`: as if the member were left out.
      if (passed) members.push([name, passed]);
    }
    return { kind: 'object', members, text: this.text(node), start: node.getStart(this.sourceFile), end: node.end };
  }

  /**
   * What a call passes for each parameter slot of the callee that is not schema data,
   * classified in the root the spread lands in. Linking matches these against the
   * arguments the callee's fragments turn out to have.
   */
  protected passedValues(node: CallLike, entry: Entry, root: RootIR): PassedValues {
    const cacheKey = `${keyOf(node)}@${root.kind}:${root.name}`;
    const cached = this.passedCache.get(cacheKey);
    if (cached) return cached;
    const k = this.kind;
    const values = new Map<string, PassedValue>();
    const literal = new Set<number>();
    const open = new Set<number>();
    let restFrom: number | undefined;
    const timely = this.isTimely(node, root);
    const context = root.kind === 'operation' ? this.hoistContext(node, root) : undefined;
    const isSchemaSlot = (index: number, name?: string) =>
      entry.slots.some((slot) =>
        slot.index === index && (name === undefined ? !slot.path.length : slot.path.length === 1 && slot.path[0] === name));

    // Properties of an object: JSX attributes or an object literal argument, in order,
    // the later winning as in JavaScript. A spread, or a computed key the compiler
    // cannot name, may override any property before it and supply any not listed.
    const properties = (index: number, list: readonly Ast.Node[], read: (property: Ast.Node) => PropertyEntry | undefined) => {
      literal.add(index);
      const entries = list.map(read);
      this.prefetchTypes(entries.flatMap((entry) => (entry?.kind === 'property' && entry.value ? [this.skipOuter(entry.value)] : [])));
      // Names listed so far, and where: a later override is reported at the property.
      const listed = new Map<string, Ast.Node>();
      entries.forEach((entry, position) => {
        if (!entry) return;
        const node = list[position]!;
        if (entry.kind === 'spread') {
          open.add(index);
          const reason = node.kind === k.SpreadAssignment || node.kind === k.JsxSpreadAttribute ? 'spread' : 'computed';
          for (const [name, at] of listed) {
            // Points at the property overridden; a computed key's message quotes the key.
            const unknown = this.unknownPassed(reason, at) as Extract<PassedValue, { kind: 'unknown' }>;
            values.set(passedValueKey(index, name), reason === 'computed' ? { ...unknown, text: this.text(node) } : { ...unknown, fix: this.moveAfterFix(name, at, node, list) });
          }
          return;
        }
        const names = entry.kind === 'property' ? [entry.name] : entry.names;
        for (const name of names) {
          if (isSchemaSlot(index, name)) continue;
          listed.set(name, node);
          const key = passedValueKey(index, name);
          if (entry.kind === 'computed') values.set(key, this.unknownPassed('computed', node));
          else if (!entry.value) values.set(key, { kind: 'literal', value: true });
          else {
            const value = this.classifyPassed(entry.value, root, timely, context);
            if (value) values.set(key, value);
            else values.delete(key);
          }
        }
      });
    };

    if (!this.isCallLike(node)) {
      properties(0, node.attributes.properties, (attribute) => {
        if (attribute.kind === k.JsxSpreadAttribute) return { kind: 'spread' };
        if (attribute.kind !== k.JsxAttribute) return undefined;
        const { name, initializer } = attribute as Ast.JsxAttribute;
        if (name.kind !== k.Identifier || (name as Ast.Identifier).text === 'key') return undefined;
        const text = (name as Ast.Identifier).text;
        if (initializer && initializer.kind === k.JsxExpression) {
          const expression = (initializer as Ast.JsxExpression).expression;
          return expression ? { kind: 'property', name: text, value: expression } : undefined;
        }
        // A bare attribute is `true`; `attr="text"` is a string literal.
        return { kind: 'property', name: text, value: initializer };
      });
      // Children are a prop too, but not one the compiler can see as a value.
      const element = node.parent as Ast.JsxElement;
      if (node.kind === k.JsxOpeningElement && element.children.length && !isSchemaSlot(0, 'children')) {
        values.set(passedValueKey(0, 'children'), this.unknownPassed('local', element));
      }
    } else {
      const args = node.arguments ?? [];
      this.prefetchTypes(args.map((arg) => this.skipOuter(arg)));
      for (let index = 0; index < args.length; index++) {
        const arg = args[index]!;
        if (arg.kind === k.SpreadElement) {
          restFrom = index;
          break;
        }
        if (isSchemaSlot(index)) continue;
        const value = this.classifyPassed(arg, root, timely, context);
        if (value) values.set(passedValueKey(index), value);
        const object = this.skipOuter(arg);
        if (object.kind !== k.ObjectLiteralExpression) continue;
        properties(index, (object as Ast.ObjectLiteralExpression).properties, (property) => {
          if (property.kind === k.SpreadAssignment) return { kind: 'spread' };
          const key = (property as Ast.PropertyAssignment).name;
          let name = this.nameOfProperty(key);
          if (name === undefined && key && key.kind === k.ComputedPropertyName) {
            const names = this.computedNames((key as Ast.ComputedPropertyName).expression);
            if (!names) return { kind: 'spread' };
            if (names.length !== 1) return { kind: 'computed', names };
            name = names[0]!;
          }
          if (name === undefined) return { kind: 'spread' };
          if (property.kind === k.PropertyAssignment) return { kind: 'property', name, value: (property as Ast.PropertyAssignment).initializer };
          if (property.kind === k.ShorthandPropertyAssignment) {
            return { kind: 'property', name, value: (property as Ast.ShorthandPropertyAssignment).name };
          }
          return { kind: 'property', name, value: property }; // a method or accessor: never a literal, so unknown
        });
      }
    }

    const leaves = !this.isCallLike(node) && !this.staysAsWritten(node);
    const clones = leaves ? this.host.clonedProps() : undefined;
    for (const name of clones?.names ?? []) {
      if (!isSchemaSlot(0, name)) values.set(passedValueKey(0, name), { ...this.unknownPassed('cloned', node), text: this.cloneText(clones!.at.get(name)!) });
    }
    if (clones?.any) for (const [key, value] of values) if (value.kind !== 'unknown') values.set(key, { ...this.unknownPassed('cloned', node), text: this.cloneText(clones.any) });
    const passed: PassedValues = { values, literal, open, restFrom, ...(leaves ? { leaves: this.leavingFrom(node as Ast.JsxOpeningElement) } : {}), ...(clones?.any ? { cloned: { text: this.cloneText(clones.any) } } : {}) };
    this.passedCache.set(cacheKey, passed);
    return passed;
  }

  private leavingFrom(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): number {
    const start = node.getStart(this.sourceFile);
    this.leaving.set(start, node.kind === this.kind.JsxOpeningElement ? node.parent : node);
    return start;
  }

  private cloneText(call: Ast.Node): string {
    return `cloneElement() at ${this.host.position(call)}`;
  }

  /**
   * Whether an element is rendered with the props written on it: it is a child of a DOM element or a fragment, or what a
   * component returns, so only React holds it. Any other may reach a `cloneElement()`: passed to one, handed to a component
   * as a prop or a child (`<Tabs><Tab todo={todo} /></Tabs>`), kept in a variable, returned by a helper.
   */
  private staysAsWritten(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): boolean {
    const k = this.kind;
    let at: Ast.Node = node.kind === k.JsxOpeningElement ? node.parent : node;
    for (;;) {
      const parent: Ast.Node | undefined = at.parent;
      if (!parent) return false;
      switch (parent.kind) {
        case k.ParenthesizedExpression:
        case k.AsExpression:
        case k.SatisfiesExpression:
        case k.NonNullExpression:
        case k.ConditionalExpression:
        case k.JsxExpression:
        case k.ArrayLiteralExpression:
          at = parent;
          continue;
        case k.BinaryExpression: {
          const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
          if (operator !== k.AmpersandAmpersandToken && operator !== k.BarBarToken && operator !== k.QuestionQuestionToken) return false;
          at = parent;
          continue;
        }
        case k.JsxFragment:
          return true;
        case k.JsxElement:
          return /^[a-z]|-/.test(this.text((parent as Ast.JsxElement).openingElement.tagName));
        case k.ReturnStatement:
        case k.ArrowFunction: {
          let fn: Ast.Node | undefined = parent;
          while (fn && !this.isFunctionBoundary(fn)) fn = fn.parent;
          if (!fn) return false;
          if (this.isArrayCallback(fn)) {
            at = fn.parent;
            continue;
          }
          const name = (fn as Ast.FunctionDeclaration).name ?? (fn.parent.kind === k.VariableDeclaration ? (fn.parent as Ast.VariableDeclaration).name : undefined);
          return !!name && /^[A-Z]/.test(this.text(name));
        }
        default:
          return false;
      }
    }
  }

  /** Whether a computed key may be `name`: its type allows it (a literal, a union of them), or any name. */
  protected mayBeKey(key: Ast.Node, name: string): boolean {
    const literal = this.literalKey(key);
    if (literal !== undefined) return literal === name;
    return this.computedNames(key)?.includes(name) ?? true;
  }

  /**
   * The property names a computed key can evaluate to, from its type: one for a
   * literal (`['n']`), several for a union of literals; undefined when it can be any.
   */
  protected computedNames(expression: Ast.Node): string[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(this.skipOuter(expression));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const names: string[] = [];
    for (const member of members) {
      if (member.flags & TypeFlags.StringLiteral) names.push((member as Sync.StringLiteralType).value);
      else if (member.flags & TypeFlags.NumberLiteral) names.push(String((member as Sync.NumberLiteralType).value));
      else return undefined;
    }
    return names.length ? names : undefined;
  }
}
