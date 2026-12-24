/**
 * The type a place gives what is handed to it: what a call's parameter, a prop or a member of an object expects of an
 * argument (`expectedAt`), and where in what is handed a type parameter stands.
 */
import type { Slot } from '../analysis-results.ts';
import type { CallLike, FnNode, Input, SinkContext, Target } from '../analysis-types.ts';
import { ELEMENT, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { same } from '../../shared/node-keys.ts';
import { GenericSummaries } from '../packages/generic-summaries.ts';

export abstract class ExpectedTypes extends GenericSummaries {
  /** Whether an expression that is not schema data may be an object holding some (in `PassedThrough`). */
  protected abstract mayHoldSchema(expression: Ast.Node): boolean;

  /**
   * An object literal written as an argument that copies schema data (`{ ...todo }`,
   * `{ ...todo, text: 'x' }`), where the callee takes the whole parameter: the data it
   * copies, which the callee's fragment is spread on, as when the data itself is passed.
   * Not when it spreads more than one object, or a property it writes holds schema data,
   * which the fragment spread on the copied data would not select.
   */
  protected dataCopyFor(
    node: CallLike, input: Input, slot: Slot | undefined, fn: FnNode | undefined,
  ): { literal: Ast.Node; targets: readonly Target[]; slot: Slot } | typeof REPORTED | undefined {
    const k = this.kind;
    if (!slot || !this.carriedAt(input.expression).length) return undefined;
    // A call's object written in place (`done({ ...todo, text: 'x' })`), or an element's props (`<Show {...todo} extra={1} />`
    // for `Show(props: Todo & { extra?: number })`): the props are a copy of the data spread into them.
    const jsx = !this.isCallLike(node);
    const argument = jsx ? undefined : node.arguments?.[input.index];
    const literal = jsx ? node.attributes : argument && this.skipOuter(argument);
    if (!literal || (!jsx && literal.kind !== k.ObjectLiteralExpression)) return undefined;
    const properties: readonly Ast.Node[] = jsx ? [...node.attributes.properties, ...this.jsxChildren(node)] : (literal as Ast.ObjectLiteralExpression).properties;
    // Another member that holds, or may hold, schema data: a spread, or a property written over the copy.
    const other = properties.find((property) => {
      if (same(property, input.expression.parent)) return false;
      let value: Ast.Node | undefined;
      if (property.kind === k.SpreadAssignment || property.kind === k.JsxSpreadAttribute) value = (property as Ast.SpreadAssignment).expression;
      else if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
      else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
      else if (property.kind === k.JsxAttribute) {
        const { name, initializer } = property as Ast.JsxAttribute;
        if (name.kind === k.Identifier && (name as Ast.Identifier).text === 'key') return false;
        if (!initializer || initializer.kind === k.StringLiteral) return false;
        value = initializer.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : initializer;
        if (!value) return false;
      } else if (jsx) {
        // A child: text says nothing; an expression or element may hold data.
        if (property.kind === k.JsxText) return false;
        value = property.kind === k.JsxExpression ? (property as Ast.JsxExpression).expression : property;
        if (!value) return false;
      }
      return !value || this.carriedAt(value).length > 0 || this.mayHoldSchema(value);
    });
    const targets = this.resolve(input.expression).targets;
    if (!other) return targets.length ? { literal, targets, slot } : undefined;
    const callee = jsx ? `<${this.text(node.tagName)}>` : this.text(node.expression);
    const parameter = fn?.parameters[input.index];
    const name = jsx ? 'its props' : parameter?.name.kind === k.Identifier ? `"${this.text(parameter.name)}"` : 'its parameter';
    const what = other.kind === k.SpreadAssignment || other.kind === k.JsxSpreadAttribute ? `also ${jsx ? 'spread' : 'spreads'} "${this.text((other as Ast.SpreadAssignment).expression)}"`
      : `also ${jsx ? 'hold' : 'holds'} "${this.text(other).split('\n')[0]}"`;
    const spread = this.skipOuter(input.expression);
    const prop = spread.kind === k.Identifier ? this.text(spread) : 'data';
    const fix = jsx ? `Pass the data as a prop of its own, ${callee.slice(0, -1)} ${prop}={${this.text(input.expression)}} />, typed with the data's type`
      : `Pass the data itself, ${callee}(${this.text(input.expression)}), and give "${callee}" what you would write over it as a parameter of its own`;
    this.report('error', codes.slotNotTraceable, jsx ? input.expression.parent : literal,
      `"${callee}" takes ${name} whole, so what it reads of ${jsx ? 'them' : 'a copy'} is selected on the data ${jsx ? 'spread into them' : 'copied'}, "${this.text(input.expression)}", ` +
      `and ${jsx ? 'they' : 'the copy'} ${what}, which may hold other schema data that would not be selected. ${fix}.`, { recipe: 'pass-data-itself' });
    return REPORTED;
  }

  /** The type a callee declares for what an input is passed as, before type arguments are inferred. */
  protected expectedAt(context: SinkContext, index: number, name: string | undefined, expression: Ast.Node): Sync.Type | undefined {
    const { node, fn } = context;
    const k = this.kind;
    let declaration: Ast.Node | undefined = fn;
    if (!declaration) {
      const tag = this.isCallLike(node) ? undefined : node.tagName;
      // Intrinsic elements (`<div>`) only have attributes the type checker knows.
      if (tag && tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return this.checker.getContextualType(expression as Ast.Expression);
      const signature = this.signatureOf(node);
      if (this.checker.isUnknownSignature(signature)) return undefined;
      declaration = signature.declaration?.resolve();
      if (!declaration) return undefined;
      // A function type of the project inside a generic type (`cell: (row: Row) => ...` of
      // `Column<Row>`): its parameter is the type argument the value was declared with
      // (`Column<Todo>`), and whatever function is stored there reads it.
      const declared = this.facts.declaredSignature(declaration);
      const own = this.facts.parameterType(declared, index);
      if (!isExternalPath(declaration.getSourceFile().fileName) && !declared.typeParameters?.length &&
          own.flags & this.host.backend.sync.TypeFlags.TypeParameter && !this.isFnNode(declaration)) {
        const instantiated = this.facts.parameterType(signature, index);
        if (!(instantiated.flags & this.host.backend.sync.TypeFlags.TypeParameter)) {
          return name === undefined ? instantiated : this.facts.propertyType(this.withoutNullish(instantiated), name);
        }
      }
      // A function value whose type a library declares in a generic type it handed out
      // (`run` of `useAction<A, R>`: `(...args: A) => ...`, a `debounce` result): it is
      // called with the arguments its type was instantiated with, and the function behind
      // it reads them, not the library. Loose only when its own signature is generic.
      if (isExternalPath(declaration.getSourceFile().fileName) && declaration.kind === k.FunctionType && !declared.typeParameters?.length && this.isLoose(own)) {
        const instantiated = this.facts.parameterType(signature, index);
        if (!this.isLoose(instantiated)) {
          return name === undefined ? instantiated : this.facts.propertyType(this.withoutNullish(instantiated), name);
        }
      }
    }
    let type: Sync.Type | undefined = this.facts.parameterType(this.facts.declaredSignature(declaration), index);
    if (name !== undefined) {
      const generic = this.withoutNullish(type).isTypeParameter();
      type = this.withoutNullish(this.constraintOf(type));
      // A property of an object handed to a place typed `any` (`Response.json({ todos })`) is as loose,
      // and so is one of an object handed to a type parameter (`structuredClone({ todo })`).
      const { TypeFlags } = this.host.backend.sync;
      if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) return type;
      // (And one of an object handed to a library's `object`, lodash's `template('<%= todo.text %>')({ todo })`.)
      if (!context.fn && !generic && type.flags & TypeFlags.NonPrimitive) return type;
      type = this.facts.propertyType(type, name) ?? this.genericIndexType(type);
    }
    return type;
  }

  /**
   * The type parameter an index signature holds, before inference: what a property of
   * an object handed to `Object.entries<T>(o: { [key: string]: T })` lands in. The
   * checker's contextual type would be the inferred type argument (the schema type), as
   * if the callee read it.
   */
  private genericIndexType(type: Sync.Type): Sync.Type | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    for (const member of members) {
      if (!(member.flags & TypeFlags.Object)) continue;
      for (const info of this.checker.getIndexInfosOfType(member)) if (info.valueType.flags & TypeFlags.TypeParameter) return info.valueType;
    }
    return undefined;
  }

  /** `expectedAt` for a path into the argument: property names, and `ELEMENT` for the items of a list. */
  protected expectedAtPath(context: SinkContext, index: number, path: readonly string[], expression: Ast.Node): Sync.Type | undefined {
    const first = path[0] === ELEMENT ? undefined : path[0];
    let type = this.expectedAt(context, index, first, expression);
    for (const segment of path.slice(first === undefined ? 0 : 1)) {
      if (!type) return undefined;
      type = this.withoutNullish(this.constraintOf(type));
      if (segment !== ELEMENT) type = this.facts.propertyType(type, segment);
      else type = this.facts.isList(type) ? this.checker.getIndexTypeOfType(type, this.host.backend.sync.IndexKind.Number) : undefined;
    }
    return type;
  }

  /** `X | null | undefined` as `X` when one type remains; unlike `getNonNullableType`, never `T & {}`. */
  protected withoutNullish(type: Sync.Type): Sync.Type {
    const { TypeFlags } = this.host.backend.sync;
    if (!(type.flags & TypeFlags.Union)) return type;
    const rest = (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
    return rest.length === 1 ? rest[0]! : type;
  }

  protected constraintOf(type: Sync.Type): Sync.Type {
    return this.facts.constraintOf(type);
  }

  /**
   * Why a prop typed with some of a schema type's fields gets no slots one member down (see `projectionHeld`): the use of it
   * the compiler does not follow, by where it is. Ends with what to do, so it is the whole message.
   */
  protected projectionBlocked(context: SinkContext, index: number, name: string | undefined): string | undefined {
    const { fn, node } = context;
    const k = this.kind;
    if (!fn?.body || name === undefined) return undefined;
    const parameter = fn.parameters[index];
    if (!parameter || parameter.dotDotDotToken || !this.projectedSlots(this.typeAt(parameter)).some((slot) => slot.path[0] === name)) return undefined;
    const block = this.projectionBlock(fn, parameter, name);
    if (!block) return undefined;
    const callee = this.text(this.isCallLike(node) ? node.expression : node.tagName);
    const at = this.host.position(block);
    const outer = this.outermost(block);
    const call = outer.parent?.kind === k.CallExpression && (outer.parent as Ast.CallExpression).arguments.some((argument) => same(argument, outer))
      ? outer.parent as Ast.CallExpression : undefined;
    const by = call ? this.shortText((call as Ast.CallExpression).expression) : undefined;
    // Inside what a call is given (`useReactTable({ data: [row] })`): handed to that call, in that part of its argument.
    let part: Ast.Node = outer;
    while (part.parent && [k.ArrayLiteralExpression, k.ObjectLiteralExpression, k.PropertyAssignment, k.ShorthandPropertyAssignment, k.SpreadElement,
      k.SpreadAssignment, k.ParenthesizedExpression].includes(part.parent.kind)) part = part.parent;
    const holder = !call && part !== outer && part.parent?.kind === k.CallExpression &&
      (part.parent as Ast.CallExpression).arguments.some((argument) => same(argument, part)) ? part.parent as Ast.CallExpression : undefined;
    const within = holder ? (outer.parent?.parent?.kind === k.PropertyAssignment ? outer.parent.parent : outer.parent!) : undefined;
    const use = block.kind === k.Parameter ? `takes "${name}" in a parameter it does not name (${at})`
      : call && !same(call.arguments[0], outer) && !same(this.declarationOf(block), parameter) && !this.within(block, fn)
        ? `is handed to ${by}() after its first argument (${at}), which calls it with "${name}" out of the compiler's sight`
        : call ? `hands "${name}" to ${by}() (${at}), which the compiler does not follow`
          : holder ? `hands "${name}" to ${this.shortText(holder.expression)}() in "${this.shortText(within!)}" (${at}), which the compiler does not follow`
            : `uses "${name}" in "${this.shortText(outer.parent ?? outer)}" (${at}), which the compiler does not follow`;
    return `"${callee}" ${use}, so what is read there of the schema objects "${name}" holds cannot be added to the query. Hand the fields ` +
      `it reads to "${callee}" as props of their own, or read them in "${callee}" itself, where the compiler follows each read.`;
  }
}
