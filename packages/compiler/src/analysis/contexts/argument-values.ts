/**
 * The value of a field's argument: constants, variables, objects written out or held, and spreads.
 */
import { getNamedType, getNullableType, isEnumType, isInputObjectType, isListType, type GraphQLField, type GraphQLInputType } from 'graphql';
import type { ArgumentSide, PagesMeta } from '../analysis-types.ts';
import { constant } from '../analyze-functions.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { DEFINE_QUERY } from '../../schema/codegen.ts';
import { codes, type Diagnostic } from '../../diagnostics/diagnostics.ts';
import { type Argument, type ArgValue, type OperationIR, type RootIR } from '../../ir.ts';
import { same } from '../../shared/node-keys.ts';
import { printArguments } from '../../shared/print.ts';
import { isRequiredInput } from '../../schema/schema-defaults.ts';
import { ContextUses } from './context-uses.ts';

export abstract class ArgumentValues extends ContextUses {
  /** The page function of a feed, the function of api.query() or the definition a node is in, if any (in `Assignments`). */
  protected abstract pagesAround(node: Ast.Node): PagesMeta | undefined;
  /** The node a parenthesized or asserted expression is in, past the wrappers (in `ContainerPuts`). */
  protected abstract skipOuterUp(node: Ast.Node | undefined): Ast.Node;

  /** An argument of a field read from a mutation/subscription result that is not known when it is sent. */
  protected notKnownWhenSent(expression: Ast.Node, operation: OperationIR, change?: string, at: Ast.Node = expression, extra?: Pick<Diagnostic, 'related'>): void {
    const field = this.operationMeta.get(operation)!.executor!.field.name;
    // A value read from the result itself (`todo.comments({ first: todo.text.length })`) is there only after the request.
    const result = !change && this.queryDataIn(expression);
    this.report('error', codes.notKnownWhenSent, at,
      `"${this.text(expression)}" must be known when the ${operation.operation} is sent, because fields read from the result of ` +
      `${field}() are part of the same request. ` +
      (result
        ? `It comes from that result (${this.text(result)}), so it is known only once the request is answered: read the field in a ` +
          'follow-up query, in a component that receives the id of the object.'
        : `Use values declared before the ${field}() call, and the language's conversions of them (Number(x), text.trim()).` + (change ?? '')),
      { ...extra, recipe: result ? 'follow-up-query' : 'values-before-call' });
  }

  /** Prints a JavaScript expression as a GraphQL value, hoisting whatever is not a literal. */
  private argumentValue(expression: Ast.Node, type: GraphQLInputType, path: readonly string[], root: RootIR): ArgValue | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const nullable = getNullableType(type) as GraphQLInputType;
    switch (node.kind) {
      case k.NullKeyword:
        return constant('null');
      case k.TrueKeyword:
        return constant('true');
      case k.FalseKeyword:
        return constant('false');
      case k.NumericLiteral:
        return constant((node as Ast.NumericLiteral).text);
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.MinusToken && unary.operand.kind === k.NumericLiteral) {
          return constant(`-${(unary.operand as Ast.NumericLiteral).text}`);
        }
        break;
      }
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral: {
        const text = (node as Ast.StringLiteral).text;
        return constant(isEnumType(getNamedType(nullable)) && !isListType(nullable) ? text : JSON.stringify(text));
      }
      case k.Identifier:
        if ((node as Ast.Identifier).text === 'undefined') return undefined;
        break;
      case k.ArrayLiteralExpression: {
        if (!isListType(nullable)) break;
        const elements = (node as Ast.ArrayLiteralExpression).elements;
        if (elements.some((element) => element.kind === k.SpreadElement || element.kind === k.OmittedExpression)) break;
        const items = elements.map((element) => this.argumentValue(element, nullable.ofType, path, root) ?? constant('null'));
        return { kind: 'list', items };
      }
      case k.ObjectLiteralExpression: {
        if (!isInputObjectType(nullable)) break;
        const fields = nullable.getFields();
        const pairs: Argument[] = [];
        let literal = true;
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          const field = name === undefined ? undefined : fields[name];
          let value: Ast.Node | undefined;
          if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
          else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
          if (!field || !value) {
            literal = false;
            break;
          }
          const printed = this.argumentValue(value, field.type, [...path, field.name], root);
          if (printed !== undefined) pairs.push({ name: field.name, value: printed });
        }
        if (literal) return { kind: 'object', fields: pairs };
        break;
      }
    }
    return this.dynamicValue(node, type, path, root);
  }

  /** The arguments of a field call such as `x.todos({ limit: 10 })`, in printing order. */
  protected fieldArguments(field: GraphQLField<unknown, unknown>, call: Ast.CallExpression, root: RootIR): Argument[] | undefined {
    const k = this.kind;
    const first = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!first || (first.kind === k.Identifier && (first as Ast.Identifier).text === 'undefined')) return [];
    if (first.kind !== k.ObjectLiteralExpression) return this.argumentsOfObject(field, call, first, root);
    // What each argument is, as the object is built: a later property wins over an earlier one, and a
    // spread that may or may not hold it wins when it does (`{ limit: 1, ...more }`): the writers since the
    // last one that surely sets it.
    type Writer = { value: Ast.Node; spread?: boolean; optional?: boolean };
    const members = new Map<string, Writer[]>();
    for (const property of (first as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) {
        // `{ ...base, offset: 1 }`: each argument the spread object holds, read from it (see `argumentsOfObject`).
        const spread = (property as Ast.SpreadAssignment).expression;
        const held = this.objectArguments(field, call, spread, `...${this.text(spread)}`);
        if (!held) return undefined;
        for (const [name, optional] of held) {
          const writer = { value: spread, spread: true, optional };
          members.set(name, optional ? [...(members.get(name) ?? []), writer] : [writer]);
        }
        continue;
      }
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      let value: Ast.Node | undefined;
      if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
      else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
      if (name === undefined || !value) {
        this.report('error', codes.argsNotLiteral, property,
          `Arguments of "${field.name}" must be "name: value" properties and spreads of objects (a method, an accessor or a computed name ` +
          `is not one): write "${this.text(property).split('\n')[0]}" as name: value.`, { recipe: 'name-value' });
        return undefined;
      }
      members.set(name, [{ value }]);
    }
    const pairs: Argument[] = [];
    for (const [name, writers] of members) {
      const definition = field.args.find((arg) => arg.name === name);
      if (!definition) continue; // the type checker reports unknown arguments
      const [{ value, spread }] = writers as [Writer];
      const printed = writers.length > 1
        ? this.spreadsValue(field, call, name, writers, definition.type, root)
        : spread ? this.dynamicValue(value, definition.type, [name], root, name) : this.argumentValue(value, definition.type, [name], root);
      if ((spread || writers.length > 1) && printed === undefined) return undefined;
      if (printed !== undefined) pairs.push({ name, value: printed });
    }
    // Sorted as printed, so the alias does not depend on the order they are written in.
    const sortKey = (arg: Argument) => printArguments([arg]);
    return pairs.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
  }

  /**
   * An argument written by several members of an arguments object literal, the later ones
   * spreads that may or may not hold it (`{ limit: 1, ...p.more }`, `{ ...p.paging, ...(big && { limit: 2 }) }`):
   * one variable, computed where the query starts as the object literal computes it, each
   * spread winning when it holds the argument. Where the query cannot compute it there (a
   * fragment, whose arguments are its props), an error that shows the expression to write.
   */
  private spreadsValue(field: GraphQLField<unknown, unknown>, call: Ast.CallExpression, name: string,
    writers: readonly { value: Ast.Node; spread?: boolean }[], type: GraphQLInputType, root: RootIR): ArgValue | undefined {
    const wrap = (text: string) => (/^[\w$.]+$/.test(text) ? text : `(${text})`);
    // The value as the object literal computes it, over the texts of its writers.
    const compose = (text: (node: Ast.Node) => string | undefined) => {
      let value: string | undefined;
      for (const writer of writers) {
        const own = text(writer.value);
        if (own === undefined) return undefined;
        if (!writer.spread) value = own;
        else {
          const object = wrap(own);
          value = `typeof ${object} === "object" && ${object} !== null && ${JSON.stringify(name)} in ${object} ? ${object}.${name} : ${value === undefined ? 'undefined' : wrap(value)}`;
        }
      }
      return value;
    };
    if (root.kind !== 'operation') {
      const source = compose((node) => this.text(node))!;
      const fn = this.fragmentFns.get(root);
      const owner = (fn && this.functionName(fn)) ?? 'this function';
      this.report('error', codes.argsNotLiteral, writers.at(-1)!.value,
        `Arguments of "${field.name}": "${name}" is written by several members of the object, the later ${writers.length > 2 ? 'ones spreads' : 'one a spread'} ` +
        `that may or may not hold it, and ${owner} reads its data with what its callers pass, which cannot choose between them. ` +
        `Compute "${name}" where ${owner} is called and pass it as a parameter, as the object computes it: ${name} = ${source}.`, { recipe: 'compute-in-caller' });
      return undefined;
    }
    // Each writer must be known where the query starts (reported as for a single argument when it is not).
    for (const writer of writers) {
      if (!this.canHoist(writer.value, root)) return this.dynamicValue(writer.value, type, [name], root, writer.spread ? name : undefined) && undefined;
    }
    const text = compose((node) => this.hoistedText(node, root, true)?.text);
    if (text === undefined) return undefined;
    const variable = this.addVariable(root, name, String(getNullableType(type)), text, writers.at(-1)!.value);
    this.recordArgument(writers.at(-1)!.value, root, [name], { variable });
    return { kind: 'variable', name: variable };
  }

  /** The condition a field call runs under, written next to it (`paging ? q.todos(...) : ...`, `paging && ...`, `if (paging)`): its text. */
  private argumentGuard(call: Ast.Node): string | undefined {
    const k = this.kind;
    for (let node = call, parent = call.parent; parent && !this.isFunctionBoundary(parent); node = parent, parent = parent.parent) {
      if (parent.kind === k.ConditionalExpression && same((parent as Ast.ConditionalExpression).whenTrue, node)) return this.text((parent as Ast.ConditionalExpression).condition);
      if (parent.kind === k.BinaryExpression && (parent as Ast.BinaryExpression).operatorToken.kind === k.AmpersandAmpersandToken && same((parent as Ast.BinaryExpression).right, node)) {
        return this.text((parent as Ast.BinaryExpression).left);
      }
      if (parent.kind === k.IfStatement && same((parent as Ast.IfStatement).thenStatement, node)) return this.text((parent as Ast.IfStatement).expression);
    }
    return undefined;
  }

  /**
   * The arguments of a field called with an object that is not a literal
   * (`query.repository(repo)`, `big ? LARGE : SMALL`): each argument it may hold is
   * read from it, as if written `{ owner: repo.owner, name: repo.name }` (see
   * `objectArguments`), under the guards of the call. Else an error that shows that call.
   */
  private argumentsOfObject(field: GraphQLField<unknown, unknown>, call: Ast.CallExpression, value: Ast.Node, root: RootIR): Argument[] | undefined {
    const held = this.objectArguments(field, call, value, this.text(value));
    if (!held) return undefined;
    const pairs: Argument[] = [];
    for (const name of held.keys()) {
      const definition = field.args.find((arg) => arg.name === name)!;
      const printed = this.dynamicValue(value, definition.type, [name], root, name);
      if (printed === undefined) return undefined;
      pairs.push({ name, value: printed });
    }
    const sortKey = (arg: Argument) => printArguments([arg]);
    return pairs.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
  }

  /**
   * The objects an arguments object may be: each side of `?:` and `??` (`big ? LARGE :
   * SMALL`), also through a const that holds one, with the value itself. What they hold
   * together is what may be sent: the type of `?:` keeps only what its sides share
   * (`{ limit }` for `{ limit }` and `{ limit, offset }`). The left of `??` is not nullish
   * where it is used.
   */
  private argumentObjects(value: Ast.Node, depth = 0, held = false): ArgumentSide[] {
    const k = this.kind;
    const node = this.skipOuter(value);
    const own = { node, type: this.typeAt(node), held };
    if (depth > 4) return [own];
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      return [...this.argumentObjects(conditional.whenTrue, depth + 1, held), ...this.argumentObjects(conditional.whenFalse, depth + 1, held)];
    }
    if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.QuestionQuestionToken) {
      const binary = node as Ast.BinaryExpression;
      const left = this.argumentObjects(binary.left, depth + 1, held).map((side) => ({ ...side, type: this.checker.getNonNullableType(side.type) }));
      return [...left, ...this.argumentObjects(binary.right, depth + 1, held)];
    }
    // `big && { offset: 1 }`, spread: the object, or nothing when `big` is falsy (spreading false, null or undefined adds no property).
    if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.AmpersandAmpersandToken && node.parent &&
        this.skipOuterUp(node.parent).kind === k.SpreadAssignment) {
      return [...this.argumentObjects((node as Ast.BinaryExpression).right, depth + 1, held), { node, type: this.typeAt(node), held, none: true }];
    }
    if (node.kind === k.Identifier) {
      // `const args = big ? LARGE : SMALL`: what either side holds, and the declared type (what writes to it may add).
      const declaration = this.declarationOf(node);
      if (declaration?.kind === k.VariableDeclaration && declaration.getSourceFile() === this.sourceFile) {
        const variable = declaration as Ast.VariableDeclaration;
        const initializer = variable.initializer && this.skipOuter(variable.initializer);
        const branches = initializer && (initializer.kind === k.ConditionalExpression ||
          (initializer.kind === k.BinaryExpression && (initializer as Ast.BinaryExpression).operatorToken.kind === k.QuestionQuestionToken));
        // Its sides are computed before the query starts, whatever they are: only what they hold counts.
        if (branches && this.isConstName(variable.name)) return [own, ...this.argumentObjects(initializer, depth + 1, true)];
      }
    }
    return [own];
  }

  /**
   * The sides of an arguments object that may be an object (see `argumentObjects`): one
   * that is null or undefined holds no argument, and its members are read with `?.`
   * where it may be (see `memberText`).
   */
  private argumentSides(value: Ast.Node): ArgumentSide[] {
    const { TypeFlags } = this.host.backend.sync;
    const nullish = TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void;
    return this.argumentObjects(value)
      .map((side) => ({ ...side, type: this.checker.getNonNullableType(side.type) }))
      .filter((side) => side.none || (!(side.type.flags & nullish) && !(side.type.flags & TypeFlags.Never)));
  }

  /**
   * The arguments an object that is not a literal holds (each with whether it may be
   * missing): every object it may be (see `argumentObjects`) has a type with only the
   * field's arguments as properties, the required ones not optional in it. Else an error
   * that names the object (`shown`, as written) and says what to write.
   */
  private objectArguments(field: GraphQLField<unknown, unknown>, call: Ast.CallExpression, value: Ast.Node, shown: string): Map<string, boolean> | undefined {
    const k = this.kind;
    const { SymbolFlags, TypeFlags } = this.host.backend.sync;
    const required = field.args.filter(isRequiredInput);
    const names = new Set(field.args.map((arg) => arg.name));
    const plain = (type: Sync.Type) => !(type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Union | TypeFlags.Intersection | TypeFlags.TypeParameter)) &&
      !!(type.flags & TypeFlags.Object) && !this.checker.getIndexInfosOfType(type).length && !this.checker.getSignaturesOfType(type, this.host.backend.sync.SignatureKind.Call).length;
    const node = this.skipOuter(value);
    const objects = node.kind === k.CallExpression ? [{ node, type: this.typeAt(node), held: false }] : this.argumentSides(value);
    const fitting = (object: ArgumentSide) => {
      const kind = object.node.kind;
      if (kind === k.ConditionalExpression || object.none) return true; // its sides are checked; a falsy side holds nothing
      if (!object.held && kind !== k.Identifier && kind !== k.PropertyAccessExpression && kind !== k.ObjectLiteralExpression) return false;
      if (!plain(object.type)) return false;
      const properties = this.checker.getPropertiesOfType(object.type);
      return properties.every((property) => names.has(property.name)) &&
        required.every((arg) => properties.some((property) => property.name === arg.name && !(property.flags & SymbolFlags.Optional)));
    };
    const failed = objects.find((object) => !fitting(object));
    if (!failed) return this.heldArguments(objects);
    // The call as it is to be written: the part that fails replaced (a spread of it by its members).
    const callStart = call.getStart(this.sourceFile);
    const rewritten = (part: Ast.Node, text: (spread: boolean) => string) => {
      const spread = part.parent?.kind === k.SpreadAssignment ? part.parent : part.parent && this.isWrapper(part.parent) && part.parent.parent?.kind === k.SpreadAssignment ? part.parent.parent : undefined;
      const target = spread ?? part;
      const start = target.getStart(this.sourceFile);
      if (start < callStart || target.end > call.end) return undefined;
      const source = this.text(call);
      return source.slice(0, start - callStart) + text(!!spread) + source.slice(target.end - callStart);
    };
    const part = same(failed.node, node) ? '' : ` (in "${shown}")`;
    if (failed.node.kind === k.CallExpression && !failed.held) {
      // `q.todos(make(paging))`: calls are not moved to where the query starts; a const holding the result is.
      const text = this.text(failed.node);
      const condition = this.argumentGuard(call);
      const passed = rewritten(failed.node, (spread) => (spread ? '...args' : 'args')) ?? `${this.text(call.expression)}(args)`;
      const pages = this.pagesAround(call);
      const before = this.startName(pages);
      this.report('error', codes.argsNotLiteral, failed.node,
        `Arguments of "${field.name}" are what "${text}" returns${part}, and calls are not moved to where the query starts, where they are needed. ` +
        (pages?.kind === 'definition'
          ? `Take them as the definition's argument, (query, args) => ${passed}, and compute them where "${pages.name ?? DEFINE_QUERY}" is run: ` +
            `startQuery(${pages.name ?? DEFINE_QUERY}, ${text}).`
          : condition
          ? `Keep the result in a const before ${before} (const args = ${condition} ? ${text} : undefined;) and pass it where it is there: args ? ${passed} : ...`
          : `Keep the result in a const before ${before} (const args = ${text};) and pass it: ${passed}`),
        { recipe: pages?.kind === 'definition' ? 'definition-argument' : 'keep-call-result' });
      return undefined;
    }
    const text = this.text(failed.node);
    const member = /^[\w$.]+$/.test(text) ? text : `(${text})`;
    // The arguments it has (a class instance's, `this`'s too), else the required ones; a spread's
    // without those written after it, which win.
    const after = new Set<string>();
    // What the literal gives each name before the spread (`{ ...defaults, ...options }`): kept where the spread's member is
    // optional, as the spread keeps it when the member is not there (`limit: options.limit ?? defaults.limit`).
    const before = new Map<string, string>();
    const spread = failed.node.parent?.kind === k.SpreadAssignment ? failed.node.parent : undefined;
    if (spread?.parent.kind === k.ObjectLiteralExpression) {
      const properties = (spread.parent as Ast.ObjectLiteralExpression).properties;
      const index = properties.indexOf(spread as Ast.ObjectLiteralElementLike);
      for (const property of properties.slice(index + 1)) {
        const name = property.kind === k.SpreadAssignment ? undefined : property.name && this.nameOfProperty(property.name);
        if (name !== undefined) after.add(name);
      }
      for (const property of properties.slice(0, index)) {
        if (property.kind === k.SpreadAssignment) {
          const held = (property as Ast.SpreadAssignment).expression;
          const heldText = this.text(held);
          const operand = /^[\w$.]+$/.test(heldText) ? heldText : `(${heldText})`;
          for (const each of this.checker.getPropertiesOfType(this.checker.getApparentType(this.typeAt(held)))) before.set(each.name, `${operand}.${each.name}`);
        } else if (property.kind === k.PropertyAssignment) {
          const name = this.nameOfProperty(property.name);
          if (name !== undefined) before.set(name, this.text((property as Ast.PropertyAssignment).initializer));
        } else if (property.kind === k.ShorthandPropertyAssignment) {
          before.set(this.text(property.name), this.text(property.name));
        }
      }
    }
    const own = this.checker.getPropertiesOfType(this.checker.getApparentType(failed.type)).map((property) => property.name).filter((name) => names.has(name));
    const shownNames = (own.length ? own : required.length ? required.map((arg) => arg.name) : field.args.slice(0, 2).map((arg) => arg.name)).filter((name) => !after.has(name));
    const optional = (name: string) => ((this.checker.getPropertyOfType(this.checker.getApparentType(failed.type), name)?.flags ?? 0) & SymbolFlags.Optional) !== 0;
    const listed = shownNames.map((name) => `${name}: ${member}.${name}${before.has(name) && optional(name) ? ` ?? ${before.get(name)}` : ''}`).join(', ');
    // (A spread with nothing left to write goes.)
    const written = (!failed.held && rewritten(failed.node, (spread) => (spread ? listed : `{ ${listed} }`))?.replace(/\{ , /, '{ ').replace(/, , /, ', ').replace(/, \}/, ' }')) ||
      `${this.text(call.expression)}({ ${listed} })`;
    this.report('error', codes.argsNotLiteral, same(failed.node, node) || failed.held ? value : failed.node,
      `Arguments of "${field.name}" must be an object literal, or a value whose type has only the arguments of "${field.name}" as properties ` +
      `(${field.args.map((arg) => `${arg.name}: ${String(arg.type)}`).join(', ')}), the required ones not optional, so the compiler can see each argument. ` +
      `"${text}"${part} is ${this.checker.typeToString(failed.type)}. Write them out: ${written}.`, { recipe: 'write-out' });
    return undefined;
  }

  /** The arguments the objects an arguments object may be hold, each with whether it may be missing (see `objectArguments`). */
  private heldArguments(objects: readonly ArgumentSide[]): Map<string, boolean> {
    const k = this.kind;
    const { SymbolFlags } = this.host.backend.sync;
    // Each argument any of them holds; missing where one of them may not hold it (a falsy side holds none).
    const held = new Map<string, boolean>();
    const sides = objects.filter((object) => object.node.kind !== k.ConditionalExpression);
    if (sides.some((object) => object.none)) {
      for (const object of sides) if (!object.none) for (const property of this.checker.getPropertiesOfType(object.type)) held.set(property.name, true);
      return held;
    }
    for (const object of sides) {
      for (const property of this.checker.getPropertiesOfType(object.type)) held.set(property.name, held.get(property.name) || !!(property.flags & SymbolFlags.Optional));
    }
    for (const name of held.keys()) {
      if (sides.some((object) => !this.facts.propertySymbol(object.type, name))) held.set(name, true);
    }
    return held;
  }
}
