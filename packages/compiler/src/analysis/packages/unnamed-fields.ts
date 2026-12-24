/**
 * Data a package may read any field of: when that is so, and what the diagnostic says to hand it instead, a misspelt
 * key included.
 */
import { getNamedType, getNullableType, isCompositeType, isListType, isNonNullType, type GraphQLField } from 'graphql';
import type { CallLike, FnNode, Input, SinkContext, Target, Value, Write } from '../analysis-types.ts';
import { HOOKS_THAT_DO_NOT_THROW, QUIET_ANY_CALLEES, REPORTED, WHOLE_READERS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { nearestNames } from '../../shared/nearest-names.ts';
import { keyOf } from '../../shared/node-keys.ts';
import { tactiqlPackageOf } from '../../shared/own-packages.ts';
import { ChildElements } from './child-elements.ts';

/** What a fix writes in place of a field the compiler cannot see is read (see `unseenFields`). */
const UNSEEN_FIELD = '<field>';

export abstract class UnnamedFields extends ChildElements {
  /** What `libraryKeys` said of a key or a field read by key, once. */
  protected readonly reportedKeys = new Set<string>();
  /** Whether `.x` can be written after an expression as it is (in `Sinks`). */
  protected abstract isPlainOperand(expression: Ast.Node): boolean;

  /**
   * Schema data handed to code outside the project (a declaration without code: a package's, the language's, a
   * `declare`) at a position typed so that it can read any field: `any`, `unknown`, `object`, `{}`, an index signature,
   * a list of those (`<BarChart data={todos}>` with `data?: any[]`). No type says which fields it reads, so none is
   * selected for it: TACTIQL1352, with the fields handed as a plain object. Quiet where the library only compares or
   * keeps the reference, or prints it (`QUIET_ANY_CALLEES`, React's and Preact's hooks: their dependency lists), and
   * where another code says it (TACTIQL1351's serializers and key listers). True when it reported.
   */
  protected libraryReadsAnything(input: Input, context: SinkContext, expected: Sync.Type): boolean {
    const k = this.kind;
    const node = context.node;
    // (Given to a setter of this module's state typed with any: TACTIQL1160 says it, with the state's type to write.)
    if (this.anyStateCall(node)) return false;
    // (Spread into an object written in the call, `isEqual({ ...todo }, {})`, it hands every field it has, as itself would.)
    if (input.spread && (!this.isCallLike(node) || input.name !== undefined)) return false;
    // (Also data typed so that it says nothing of it where it is handed, `rows as readonly unknown[]`, a const annotated
    // so: still the data, and whatever the library's own type, what it is handed tells it nothing of the fields.)
    const typed = this.heldData(this.typeAt(input.expression), 0);
    // (A type the library computes from the rest of the call, react-i18next's `<Trans i18nKey="hello" values={todo} />`,
    // names no field where the checker, asked what it is in this call, gives an open type or the data's own back.)
    const computed = typed.length > 0 && this.computedType(expected);
    if (typed.length && !this.readsAnything(expected, 0) && !(computed && this.asksForNothing(input.expression))) return false;
    const carried = typed.length ? typed : this.looseData(input.expression);
    // A live query's signal handed on is TACTIQL1148's (`checkSignalSites`).
    if (!carried.length || this.isSignalType(this.typeAt(input.expression))) return false;
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature) || !signature.declaration) return false;
    const path = signature.declaration.path;
    if (path === this.host.generatedPath || !!tactiqlPackageOf(path)) return false;
    const declaration = signature.declaration.resolve();
    if (!declaration || (declaration as { body?: Ast.Node }).body) return false;
    // A function type written in the project as a prop's or a parameter's (`onPick: (todo: any) => void`; not an interface's
    // method, or a list of them that another module fills): the code that reads what it is given is the
    // project's, and the parameter typed any is the place to type (TACTIQL1160), not a package's that reads what it is handed.
    if (declaration.kind === k.FunctionType && (declaration.parent?.kind === k.PropertySignature || declaration.parent?.kind === k.Parameter) &&
        !isExternalPath(path) && typed.length && expected.flags & this.host.backend.sync.TypeFlags.Any) {
      const own = this.checker.typeToString(this.typeAt(input.expression));
      const parameter = this.isCallLike(node) ? (declaration as Ast.SignatureDeclaration).parameters?.[input.index] : undefined;
      const name = parameter && parameter.name.kind === k.Identifier ? `"${this.text(parameter.name)}"` : undefined;
      const callee = this.shortText(this.isCallLike(node) ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
      this.report('error', codes.typedAny, input.expression,
        `"${this.shortText(input.expression)}" is schema data (${own}) handed to "${callee}"${name ? `, whose parameter ${name} is typed any` : ', typed any there'}, where any ` +
          `stands for it or for data inside it, so the fields read from it there cannot be followed back to the query and are not fetched. ` +
          `Type ${name ?? 'it'} as ${own} where "${callee}" is typed${this.importNote(own, this.file)}.`,
        { recipe: 'type-parameter' });
      return true;
    }
    // A test's assertion typed any or unknown (chai's `expect(val: any)`, node's `deepEqual(actual: unknown)`): it compares
    // the whole value, and a field the expected value has and the fetched one lacks fails it out loud (`ASSERTION_PACKAGES`).
    if (this.assertionPackage(declaration)) return false;
    // A type guard or assertion (`isComment(value: unknown): value is Comment`) tells what the value is, as TACTIQL1096
    // takes it (`checkSerialized`); a read it guards is selected on the type it narrows to.
    if ((declaration as { type?: Ast.Node }).type?.kind === k.TypePredicate) return false;
    const call = this.isCallLike(node);
    // (Data typed loosely handed alone to a call whose own type there is a type parameter, `expect<T>(actual: T)`: the
    // package takes it as it takes the data typed, which the test above decides. Not beside other arguments or in an
    // element, whose keys, `sortBy(rows as unknown[], 'text')`, `<Bar dataKey="text">`, nothing ties to its fields.)
    if (!typed.length && call && node.kind === k.CallExpression && (node as Ast.CallExpression).arguments.length === 1 && input.name === undefined) {
      const own = (declaration as Ast.SignatureDeclaration).parameters?.[0];
      if (own && this.mentionsTypeParameter(this.withoutNullish(this.typeAt(own)), 0)) return false;
    }
    const calleeNode = call ? this.skipOuter((node as Ast.CallExpression).expression) : (node as Ast.JsxOpeningLikeElement).tagName;
    const owner = calleeNode.kind === k.PropertyAccessExpression ? this.skipOuter((calleeNode as Ast.PropertyAccessExpression).expression) : undefined;
    const member = calleeNode.kind === k.PropertyAccessExpression ? (calleeNode as Ast.PropertyAccessExpression).name.text
      : calleeNode.kind === k.Identifier ? (calleeNode as Ast.Identifier).text : undefined;
    const ownerName = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
    const qualified = ownerName ? `${ownerName}.${member}` : member;
    const library = /[\\/]lib\.[\w.]+\.d\.ts$/.test(path);
    if (library && qualified !== undefined && (QUIET_ANY_CALLEES.has(qualified) || (ownerName === 'console') || WHOLE_READERS.has(qualified))) return false;
    // `.call()`, `.apply()`, `.bind()` and `Reflect.apply()` hand the data to the function they run, which is followed
    // or refused as that function (TACTIQL1007, TACTIQL1160), not to themselves.
    if (library && (qualified === 'Reflect.apply' || qualified === 'Reflect.construct' || (owner && (member === 'call' || member === 'apply' || member === 'bind')))) return false;
    // React's and Preact's hooks keep their dependencies to compare them: imported, or declared without code by name.
    if (call && node.kind === k.CallExpression && (this.libraryHook(node as Ast.CallExpression) || (member !== undefined && !owner && HOOKS_THAT_DO_NOT_THROW.has(member)))) return false;
    const callee = this.shortText(calleeNode);
    const parameter = call ? (declaration as Ast.SignatureDeclaration).parameters?.[input.index] : undefined;
    const place = input.name !== undefined ? (call ? `"${input.name}" of its argument` : `<${callee} ${input.name}>`)
      : parameter?.name.kind === k.Identifier ? `its parameter "${this.foreignText(parameter.name)}"` : `its argument ${input.index + 1}`;
    const typeText = computed ? 'by what the rest of the call gives the library' : this.checker.typeToString(typed.length ? expected : this.typeAt(input.expression));
    const list = this.facts.isList(this.withoutNullish(this.typeAt(input.expression)));
    // The fields the call names beside the data (`dataKey="votes"`), else two of the type's.
    const written = new Set<string>();
    const look = (value: Ast.Node | undefined) => {
      const key = value && this.literalKey(value);
      if (key !== undefined && carried.some((type) => !!this.schema.field(type, key))) written.add(key);
    };
    if (call) {
      for (const argument of (node as Ast.CallExpression).arguments) {
        look(argument);
        const literal = this.skipOuter(argument);
        if (literal.kind === k.ObjectLiteralExpression) {
          for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
            if (property.kind === k.PropertyAssignment) look((property as Ast.PropertyAssignment).initializer);
          }
        }
      }
    } else {
      for (const attribute of (node as Ast.JsxOpeningLikeElement).attributes.properties) {
        const value = attribute.kind === k.JsxAttribute ? (attribute as Ast.JsxAttribute).initializer : undefined;
        look(value?.kind === k.JsxExpression ? (value as Ast.JsxExpression).expression : value);
      }
    }
    // (And the paths the code names around the call, `get(todo, 'author.name')`, kept where they are: see `namedPaths`.)
    const named = [...new Set([...written, ...this.namedPaths(node, input.expression, carried)])];
    const fields = named.length ? named : this.fieldsToHand(carried);
    const text = this.shortText(input.expression);
    const item = carried[0]!.charAt(0).toLowerCase() + carried[0]!.slice(1);
    // Data itself, or an object holding it in a property (`{ todo }` kept in a const, a class component's props).
    const itself = this.facts.carried(this.typeAt(input.expression)).length > 0 || !typed.length;
    // (Data cast to a loose type where it is handed, `todos as unknown[]`: the fix starts from what is cast.)
    const baseNode = typed.length ? input.expression : this.skipOuter(input.expression);
    const base = this.shortText(baseNode);
    // (Before `.map(...)`: in parentheses unless a member can follow it as written, `(todos as Todo[]).map`.)
    const baseOperand = this.isPlainOperand(baseNode) ? base : `(${base})`;
    // What a library call made of other data (`fp.omitBy(f, todo)` handed to `fp.get`, its result typed by the fields'
    // types): the plain object goes in where that data does, with the paths named of it, since the paths read of the
    // result are the data's (`fp.omitBy(f, { author: ... })`).
    const made = this.skipOuter(input.expression);
    const source = made.kind === k.CallExpression ? (made as Ast.CallExpression).arguments.find((argument) =>
      this.isPlainOperand(this.skipOuter(argument)) && this.facts.direct(this.withoutNullish(this.typeAt(argument))).length) : undefined;
    const sourceNames = source ? this.facts.direct(this.withoutNullish(this.typeAt(source))) : [];
    const madeText = this.sourceFile.text.slice(made.getStart(this.sourceFile), made.end);
    const remade = source && !sourceNames.every((name) => carried.includes(name)) && madeText.length <= 160 && !madeText.includes('\n') ? (() => {
      const paths = this.namedPaths(node, input.expression, sourceNames);
      const at = source.getStart(this.sourceFile) - made.getStart(this.sourceFile);
      const operand = this.shortText(source);
      const object = `{ ${this.plainFields(sourceNames, operand, paths.length ? paths : this.fieldsToHand(sourceNames)).join(', ')} }`;
      return `${madeText.slice(0, at)}${object}${madeText.slice(at + (source.end - source.getStart(this.sourceFile)))}`;
    })() : undefined;
    const fix = remade ?? (!itself
      ? (list ? undefined : this.handedObject(input.expression, carried, fields)) ?? `an object of the fields it needs, read by name from "${text}"`
      : list
        ? `${baseOperand}.map((${item}) => ({ ${this.plainFields(carried, item, fields).join(', ')} }))`
        : `{ ${this.plainFields(carried, this.isPlainOperand(this.skipOuter(input.expression)) ? base : `(${base})`, fields).join(', ')} }`);
    this.report('error', codes.libraryAny, input.expression,
      `"${text}" ${itself ? 'is' : 'holds'} ${carried.join(' | ')} data ${input.spread ? 'spread into an object ' : ''}handed to "${callee}" as ${place}, typed ${typeText}, which lets it read any field, and the compiler ` +
        'cannot see which it reads: only the fields the code names are fetched, so a field it reads would be missing at run time. ' +
        (remade ? `Hand "${this.shortText(source!)}" in as a plain object of the fields read: ${remade}.${this.unseenNote(remade)}`
          : `Hand it the fields it needs as ${list && itself ? 'plain rows' : 'a plain object'}: ${fix}.${this.unseenNote(fix)}`),
      { recipe: list ? 'map-to-fields' : 'hand-the-fields' });
    return true;
  }

  /**
   * Whether what a call or element runs is code the compiler does not see: a package's (`packageCode`), or a function or
   * const of the project declared without code (`declare function Table(...)`), not an overload with an implementation.
   * Not a method of an interface, which the project's own classes may implement.
   */
  private codeUnseen(node: CallLike): boolean {
    const k = this.kind;
    if (this.packageCode(node)) return true;
    const bodiless = (declared: Ast.Node | undefined): boolean => {
      if (!declared) return false;
      if (declared.kind === k.FunctionDeclaration) return !(declared as FnNode).body && !this.implementationOf(declared);
      return declared.kind === k.VariableDeclaration && !(declared as Ast.VariableDeclaration).initializer &&
        !!(declared.parent.parent.flags & this.host.backend.ast.NodeFlags.Ambient);
    };
    if (!this.isCallLike(node)) {
      const { fn } = this.tagComponent(node);
      if (fn) return bodiless(fn);
      const tag = node.tagName;
      return bodiless(tag.kind === k.Identifier ? this.declarationOf(tag) : undefined);
    }
    const declaration = this.signatureOf(node).declaration;
    if (!declaration || declaration.path === this.host.generatedPath || !!tactiqlPackageOf(declaration.path)) return false;
    return bodiless(declaration.resolve());
  }

  /**
   * Schema data that a function handed to code out of sight returns where that code's type lets it read anything
   * (react-virtualized's `rowGetter: (info: Index) => any`, whose rows come back to a `<Column cellRenderer>` typed any, or
   * are read by its `dataKey`): no type says which fields it reads, so none would be fetched. TACTIQL1352 at what is
   * returned, with the fields returned as a plain object. Each return of a block, both sides of a conditional, a module
   * helper's result. Not where the return type is `void` (the value is dropped), a type parameter or a type that names
   * the data (followed as any callback), nor for a scalar read off the data, nor for what the function returns of its own
   * parameters: the code it is handed to gave it that (lodash's iteratees return `NotVoid`, which is unknown:
   * `sortBy(todos, (todo) => todo.author)`), and what it reads of its own data is the call's that handed it over.
   */
  protected returnedToAnything(node: CallLike, inputs: readonly Input[]): void {
    const k = this.kind;
    // (A name, only where its declaration may be a function the compiler follows: `rows = todos.filter(...)` is not one,
    // and asking the checker for every name handed to a package would cost each module a round trip.)
    const mayBeFunction = (name: Ast.Node): boolean => {
      const declared = this.declarationOf(name);
      if (!declared) return false;
      if (declared.kind === k.FunctionDeclaration) return true;
      const initializer = declared.kind === k.VariableDeclaration ? (declared as Ast.VariableDeclaration).initializer : undefined;
      if (!initializer) return false;
      const value = this.skipOuter(initializer);
      return this.isFunctionLiteral(value) || [k.ConditionalExpression, k.BinaryExpression, k.Identifier, k.PropertyAccessExpression,
        k.ElementAccessExpression].includes(value.kind) ||
        (value.kind === k.CallExpression && /\buseCallback$/.test(this.shortText((value as Ast.CallExpression).expression)));
    };
    const candidates = inputs.filter((input) => {
      if (input.spread) return false;
      const value = this.skipOuter(input.expression);
      return this.isFunctionLiteral(value) || (value.kind === k.Identifier && mayBeFunction(value));
    });
    // (A call's function literals are not among its inputs: each at its place, up to a spread, after which places are not known.)
    if (this.isCallLike(node)) {
      for (const [index, argument] of (node.arguments ?? []).entries()) {
        if (argument.kind === k.SpreadElement) break;
        if (this.isFunctionLiteral(this.skipOuter(argument))) candidates.push({ index, name: undefined, expression: argument, spread: false });
      }
    }
    if (!candidates.length || !this.codeUnseen(node)) return;
    const { TypeFlags } = this.host.backend.sync;
    const context: SinkContext = { node, fn: undefined, entry: undefined };
    const callee = this.shortText(this.isCallLike(node) ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
    for (const input of candidates) {
      const value = this.skipOuter(input.expression);
      const fns = this.isFunctionLiteral(value) ? [value as FnNode] : this.followedFunctions(value);
      if (!fns?.length) continue;
      // (As the checker types the function where it stands: a prop's type with the element's type arguments, `(info) => any`.)
      const expected = this.checker.getContextualType(input.expression as Ast.Expression) ?? this.expectedAt(context, input.index, input.name, input.expression);
      if (!expected) continue;
      const returns = this.facts.callSignaturesOf(this.withoutNullish(expected)).map((signature) => this.checker.getReturnTypeOfSignature(signature));
      const loose = returns.find((type) => !(type.flags & (TypeFlags.Void | TypeFlags.Undefined | TypeFlags.Never)) && this.readsAnything(type, 0));
      if (!loose) continue;
      const leaves = (at: Ast.Node, into: Ast.Node[]): Ast.Node[] => {
        const inner = this.skipOuter(at);
        if (inner.kind === k.ConditionalExpression) {
          leaves((inner as Ast.ConditionalExpression).whenTrue, into);
          leaves((inner as Ast.ConditionalExpression).whenFalse, into);
        } else if (inner.kind === k.BinaryExpression && [k.QuestionQuestionToken, k.BarBarToken, k.AmpersandAmpersandToken]
          .includes((inner as Ast.BinaryExpression).operatorToken.kind)) {
          if ((inner as Ast.BinaryExpression).operatorToken.kind !== k.AmpersandAmpersandToken) leaves((inner as Ast.BinaryExpression).left, into);
          leaves((inner as Ast.BinaryExpression).right, into);
        } else into.push(inner);
        return into;
      };
      const what = input.name !== undefined ? `"${input.name}"` : 'the function';
      for (const fn of fns) {
        // The names the function's parameters bind (`({ index })`, `(todo)`): what it returns of them is what the code it is
        // handed to gave it (lodash's `sortBy(todos, (todo) => todo.author)`), whose reads are that code's call's to follow.
        const own = new Set<string>();
        const bind = (name: Ast.Node): void => {
          if (name.kind === k.Identifier) own.add((name as Ast.Identifier).text);
          else if (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) {
            for (const element of (name as Ast.ObjectBindingPattern).elements) if (element.kind === k.BindingElement && (element as Ast.BindingElement).name) bind((element as Ast.BindingElement).name!);
          }
        };
        for (const parameter of fn.parameters) bind(parameter.name);
        const fromOwn = (leaf: Ast.Node): boolean => {
          const root = this.rootOf(leaf);
          if (root.kind === k.Identifier) return own.has((root as Ast.Identifier).text);
          if (root.kind !== k.CallExpression) return false;
          const roots = ((root as Ast.CallExpression).arguments ?? []).map((argument) => this.rootOf(argument)).filter((each) => each.kind === k.Identifier);
          return roots.some((each) => own.has((each as Ast.Identifier).text)) && roots.every((each) => own.has((each as Ast.Identifier).text) || !this.carriedAt(each).length);
        };
        for (const returned of this.returnsOf(fn).flatMap((each) => leaves(each, []))) {
          if (fromOwn(returned)) continue;
          const typenames = this.heldData(this.typeAt(returned), 0);
          if (!typenames.length || this.reportedKeys.has(`returned:${keyOf(returned)}`)) continue;
          this.reportedKeys.add(`returned:${keyOf(returned)}`);
          const text = this.shortText(returned);
          const fields = this.unseenFields();
          const list = this.facts.isList(this.withoutNullish(this.typeAt(returned)));
          const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
          const plain = list ? `${this.isPlainOperand(returned) ? text : `(${text})`}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} }))`
            : `({ ${fields.map((field) => `${field}: ${text}${this.mayBeNullish(returned) ? '?.' : '.'}${field}`).join(', ')} })`;
          this.report('error', codes.libraryAny, returned,
            `"${text}" is ${typenames.join(' | ')} data that ${what} returns to "${callee}", whose type for it (${this.checker.typeToString(loose)}) ` +
              'lets it read any field, and the compiler cannot see which it reads: only the fields the code names are fetched, so a field it ' +
              `reads would be missing at run time. Return the fields it needs as a plain object: ${plain}.${this.unseenNote(plain, `"${callee}" reads`)}`,
            { recipe: 'return-the-fields' });
        }
      }
    }
  }

  /** Whether a declared type, possibly null, is a conditional type no type argument has settled. */
  private computedType(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    return type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes().some((member) => !!(member.flags & TypeFlags.Conditional))
      : !!(type.flags & TypeFlags.Conditional);
  }

  /** Whether what the checker expects of an expression where it stands is an open type, or no more than the expression's own. */
  private asksForNothing(expression: Ast.Node): boolean {
    const expected = this.checker.getContextualType(expression as Ast.Expression);
    if (!expected) return true;
    const own = this.withoutNullish(this.typeAt(expression));
    const asked = this.withoutNullish(expected);
    return this.readsAnything(asked, 0) || asked.id === own.id || this.checker.typeToString(asked) === this.checker.typeToString(own);
  }

  /** Whether a library's declared type lets it read any field of what it is handed (see `libraryReadsAnything`). */
  private readsAnything(expected: Sync.Type, depth: number): boolean {
    if (depth > 3) return false;
    const { TypeFlags } = this.host.backend.sync;
    // A type parameter is the library's promise that it does not know the fields (see `libraryKeys`).
    if (expected.flags & TypeFlags.TypeParameter) return false;
    const type = this.withoutNullish(expected);
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive)) return true;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.readsAnything(member, depth + 1));
    if (!(type.flags & TypeFlags.Object)) return false;
    if (this.facts.isList(type)) return this.listItemTypes(type).some((item) => this.readsAnything(item, depth + 1));
    if (this.facts.callSignaturesOf(type).length) return false;
    // `{}`, `Record<string, any>`, `{ [key: string]: unknown }`: an object of any keys.
    if (this.checker.getIndexInfosOfType(type).some((info) => this.readsAnything(info.valueType, depth + 1))) return true;
    return !this.checker.getPropertiesOfType(type).length && !this.facts.direct(type).length;
  }

  /**
   * What a fix writes for the fields that code out of sight reads, where the compiler cannot see which: `<field>`, never
   * fields of the type. Picked from the type, they would pass for the answer, and applied as written the field really read
   * would be missing at run time with nothing said (`template('<%= author.email %>')` handed `{ id: todo.id, name: todo.name }`).
   * Said with `unseenNote`.
   */
  protected unseenFields(): string[] {
    return [UNSEEN_FIELD];
  }

  /**
   * The fields a fix writes in an object to hand to code out of sight in place of the whole, where it cannot see which it
   * reads: the id where the type has one, since such code (analytics, a store) tells the objects apart by it, and
   * `unseenFields`.
   */
  protected fieldsToHand(typenames: readonly string[]): string[] {
    return typenames.every((typename) => this.schema.field(typename, 'id')) ? ['id', UNSEEN_FIELD] : [UNSEEN_FIELD];
  }

  /** The sentence after a fix that holds `unseenFields`, saying what to write there; nothing for one that names the fields. */
  protected unseenNote(fix: string, reads = 'it reads'): string {
    return fix.includes(UNSEEN_FIELD) ? ` Write each field ${reads} in place of ${UNSEEN_FIELD}: the compiler cannot see which they are.` : '';
  }

  /**
   * The value a fix hands in place of `expression`, data of `typenames` itself or an object literal that holds it
   * (`useForm({ defaultValues: { entry: todo } })`): a plain object of `fields` where the data is, the rest as written, so
   * what it prints has the shape of what it replaces (`{ entry: { ... } }`). Undefined for anything else.
   */
  protected handedObject(expression: Ast.Node, typenames: readonly string[], fields: readonly string[], depth = 0): string | undefined {
    const k = this.kind;
    const value = this.skipOuter(expression);
    if (this.facts.carried(this.withoutNullish(this.typeAt(value))).length) {
      const text = this.shortText(value);
      const object = `{ ${this.plainFields(typenames, this.isPlainOperand(value) ? text : `(${text})`, fields).join(', ')} }`;
      // (Data that may be null stays null: `todo && { ... }`.)
      return depth && this.isPlainOperand(value) && this.mayBeNullish(value) ? `${text} && ${object}` : object;
    }
    if (value.kind !== k.ObjectLiteralExpression || depth > 3) return undefined;
    let found = false;
    const properties = (value as Ast.ObjectLiteralExpression).properties.map((property) => {
      const held = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name as Ast.Node : undefined;
      const inner = held && this.carriedAt(held).length ? this.handedObject(held, typenames, fields, depth + 1) : undefined;
      if (inner === undefined) return this.shortText(property);
      found = true;
      return `${this.shortText((property as Ast.PropertyAssignment).name)}: ${inner}`;
    });
    return found ? `{ ${properties.join(', ')} }` : undefined;
  }

  /** `unseenNote` within a sentence. */
  protected unseenAside(fix: string, reads = 'it reads'): string {
    return fix.includes(UNSEEN_FIELD) ? ` (with each field ${reads} in place of ${UNSEEN_FIELD}, which the compiler cannot see)` : '';
  }

  /** For `libraryKeys`: a field of the data's type, to show in a message. */
  protected keyExample(typenames: readonly string[]): string {
    const type = this.schema.schema.getType(typenames[0]!);
    const fields = type && 'getFields' in type ? Object.values((type as { getFields(): Record<string, GraphQLField<unknown, unknown>> }).getFields()) : [];
    const field = fields.find((each) => !each.args.length && !isCompositeType(getNamedType(each.type)) && each.name !== 'id') ?? fields[0];
    return `'${field?.name ?? 'id'}'`;
  }

  /**
   * For `libraryKeys`: select a path of field names a library reads by key on data of `typenames`. An index after a list
   * (`'author.todos.0.text'`, AG Grid's paths) is its item, whose fields follow. A first name that is no field of the type
   * is none of the data's, or no key at all (the value of lodash's `[key, value]` pair, `find(todos, ['text', 'x'])`):
   * left out. A later one (`'author.bogus'`) reads undefined at run time, whatever is fetched: TACTIQL1013 at the string. A
   * field that takes arguments cannot be read by key: TACTIQL1007. Where `rows` is given (the type of the rows, the path
   * written as one string at a position known to take a key), a name that is no field and is near one is TACTIQL1019. `from`:
   * the data is what the path reaches at that name, past a member the code wrote (`owner` of `{ ...todo, owner: viewer }`).
   */
  protected selectPath(targets: readonly Target[], typenames: readonly string[], path: readonly string[], site: Ast.Node, callee: string,
    read: Ast.Node = site, written: Ast.Node = read, rows?: Sync.Type, from = 0): void {
    let current = targets;
    let types = typenames;
    let list = false;
    for (const [at, name] of path.entries()) {
      if (at < from) continue;
      if (list && /^\d+$/.test(name)) {
        list = false;
        continue;
      }
      const fields = types.map((type) => this.schema.field(type, name)).filter((field) => !!field);
      if (name === '__typename') {
        this.selectField(current, types, name, read);
        return;
      }
      // A member the code wrote into a copy of the data (`owner` of `{ ...todo, owner: viewer }`), also in place of a field
      // (`author: { ...todo.author, by: viewer }`): the path goes on through what it is written as.
      const anew = this.writtenAnew(current, name);
      if (anew && (!fields.length || anew.members || anew.lazy)) this.selectWritten(anew, path, at + 1, site, callee, read, written);
      if (!fields.length) {
        if (anew) return;
        if (rows) this.unfieldedKey(types, path, at, written, callee, site, rows);
        else if (at) this.noFieldKey(types, path, at, written, callee, site);
        return;
      }
      if (fields.some((field) => field!.args.some((arg) => isNonNullType(arg.type)) || field!.args.length > 0)) {
        if (this.reportedKeys.has(`${keyOf(site)}:${name}`)) return;
        this.reportedKeys.add(`${keyOf(site)}:${name}`);
        this.report('error', codes.slotNotTraceable, site,
          `"${callee}" reads "${path.slice(0, at + 1).join('.')}" of "${this.shortText(site)}" by key, and "${name}" takes arguments, which a read by ` +
            'key does not pass. Read the field before the call and hand the library what it needs.',
          { recipe: 'type-with-fields' });
        return;
      }
      current = this.selectField(current, types, name, read);
      list = isListType(getNullableType(fields[0]!.type));
      const named = this.schema.compositeFieldType(fields[0]!);
      if (!named) return;
      types = this.schema.possibleTypes(named);
    }
  }

  /** (The rest of a path a library reads by key, from `at` on, of a value the code wrote into the data: see `selectPath`.) */
  protected selectWritten(value: Value, path: readonly string[], at: number, site: Ast.Node, callee: string, read: Ast.Node, written: Ast.Node): void {
    while (at < path.length && /^\d+$/.test(path[at]!)) at++;
    if (at === path.length) return;
    if (value.targets.length) {
      const typenames = [...new Set(value.targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))].sort();
      this.selectPath(value.targets, typenames, path, site, callee, read, written, undefined, at);
      return;
    }
    const why = value.why;
    if (!why) {
      const member = this.memberOf(value, path[at]!, read, undefined);
      if (member !== value) this.selectWritten(member, path, at + 1, site, callee, read, written);
      return;
    }
    const once = `${keyOf(written)}:${path.join('.')}`;
    if (why === REPORTED || this.reportedKeys.has(once)) return;
    this.reportedKeys.add(once);
    this.report('error', codes.libraryAny, written,
      `Cannot tell which field "${callee}" reads by "${path.join('.')}" on "${this.shortText(site)}": "${path.slice(0, at).join('.')}" is data the code ` +
        `put there, and ${why}, so the field would not be fetched and would be missing at run time. Read it before the call and hand the library ` +
        'a plain object of the fields it needs.',
      { recipe: 'hand-the-fields' });
  }

  /**
   * A name, `path[at]`, written in `written` at a position known to take a key of the rows (see `libraryKeys`'
   * `certainKeys`), that is no field of `types`: TACTIQL1019 where a field is near it (`misspeltKey`); nothing where the
   * rows' own type has it or a name as near (`texts` of `Todo & { texts: number }`: the code's), or may have any (`any`);
   * else TACTIQL1013, as a later name of a path that is no field: the library reads undefined there.
   */
  protected unfieldedKey(types: readonly string[], path: readonly string[], at: number, written: Ast.Node, callee: string, site: Ast.Node, rows: Sync.Type): void {
    if (this.misspeltKey(types, path, at, written, callee, site, rows)) return;
    const name = path[at]!;
    const own = /^\d+$/.test(name) ? undefined : this.rowsNames(rows, path.slice(0, at));
    if (!own || own.includes(name)) return;
    // (Near none of the fields, as `misspeltKey` found: one near here is a name of the rows' own.)
    if (nearestNames(name, [...this.byKeyFields(types).keys(), ...own]).length) return;
    this.noFieldKey(types, path, at, written, callee, site);
  }

  /** TACTIQL1013: a library reads `path` by key, and `path[at]` is no field of `types`, so it reads undefined at run time. */
  private noFieldKey(types: readonly string[], path: readonly string[], at: number, written: Ast.Node, callee: string, site: Ast.Node): void {
    if (this.reportedKeys.has(`${keyOf(written)}:${path.join('.')}`)) return;
    this.reportedKeys.add(`${keyOf(written)}:${path.join('.')}`);
    this.report('error', codes.computedKey, written,
      `"${callee}" reads "${path.join('.')}" of "${this.shortText(site)}" by key, and "${path[at]}" is no field of ${types.join(' or ')}: ` +
        `it reads undefined at run time. Name a field of ${types.join(' or ')} there (for example ${this.keyExample(types)}).`,
      { recipe: 'type-key' });
  }

  /**
   * TACTIQL1019: `path[at]`, written in `written` where a key of the rows goes (see `libraryKeys`' `certainKeys`), names no
   * field of `types`, and a field of theirs is near it (`nearestNames`): the library reads undefined there, and the field it
   * is near is most likely the one meant. Not where the rows' own type has a property by that name (`texts` of `Todo & {
   * texts: number }`: a name the code gave them), or one as near (see `misspeltNear`). The fix, where one field is nearest and the string is written in this module as it reads,
   * writes that field in its place, the rest of the path kept; it is a suggestion. True when said.
   */
  private misspeltKey(types: readonly string[], path: readonly string[], at: number, written: Ast.Node, callee: string, site: Ast.Node, rows: Sync.Type): boolean {
    const name = path[at]!;
    const near = this.misspeltNear(types, path, at, rows);
    if (!near) return false;
    const { owners, nearest } = near;
    const once = `misspelt:${keyOf(written)}:${path.slice(0, at + 1).join('.')}`;
    if (this.reportedKeys.has(once)) return true;
    this.reportedKeys.add(once);
    const whose = (field: string) => `"${field}" of ${owners.get(field)!.join(' and ')}`;
    const replaced = (field: string) => [...path.slice(0, at), field, ...path.slice(at + 1)].join('.');
    const string = this.skipOuter(written);
    const raw = (string.kind === this.kind.StringLiteral || string.kind === this.kind.NoSubstitutionTemplateLiteral) && string.getSourceFile().fileName === this.file
      ? this.sourceFile.text.slice(string.getStart(this.sourceFile) + 1, string.end - 1) : undefined;
    const fix = nearest.length === 1 && raw === path.join('.') ? (() => {
      const start = string.getStart(this.sourceFile) + 1 + path.slice(0, at).reduce((sum, each) => sum + each.length + 1, 0);
      return { description: `Write '${replaced(nearest[0]!)}'`, suggested: true, edits: [{ file: this.file, start, end: start + name.length, text: nearest[0]! }] };
    })() : undefined;
    this.report('error', codes.misspeltField, written,
      `"${callee}" reads "${path.join('.')}" of "${this.shortText(site)}" by key, and "${name}" names no field of ${types.join(' or ')}, so nothing ` +
        'is fetched for it and it reads undefined at run time. ' +
        (nearest.length === 1
          ? `It is most likely a misspelling of ${whose(nearest[0]!)}: write '${replaced(nearest[0]!)}'.`
          : `It is as near to ${nearest.map(whose).join(' as to ')}: write the one meant (${nearest.map((field) => `'${replaced(field)}'`).join(' or ')}).`),
      { recipe: 'nearest-field', ...(fix ? { fix } : {}) });
    return true;
  }

  /**
   * For `misspeltKey`: the fields of `types` that `path[at]`, no field of theirs, is near, with the types that have each.
   * Undefined where none is, or where the name is the rows' own or as near to one of theirs that is no field (`texts` of
   * `Todo & { texts: number }`): the code's, not a misspelling.
   */
  protected misspeltNear(types: readonly string[], path: readonly string[], at: number, rows: Sync.Type): { owners: Map<string, string[]>; nearest: string[] } | undefined {
    const name = path[at]!;
    // (A text with anything else in it is a template or a sentence, i18n's `'{text} left'`, not a field's name written wrong.)
    const own = !/^[\w$-]+$/.test(name) || /^\d+$/.test(name) ? undefined : this.rowsNames(rows, path.slice(0, at));
    if (!own || own.includes(name)) return undefined;
    const owners = this.byKeyFields(types);
    const nearest = nearestNames(name, [...owners.keys(), ...own]);
    return nearest.length && nearest.every((each) => owners.has(each)) ? { owners, nearest } : undefined;
  }

  /** The fields of `types` a library can read by key (no arguments), each with the types that have it. */
  private byKeyFields(types: readonly string[]): Map<string, string[]> {
    const owners = new Map<string, string[]>();
    for (const type of types) {
      const named = this.schema.schema.getType(type);
      const fields = named && 'getFields' in named ? Object.values((named as { getFields(): Record<string, GraphQLField<unknown, unknown>> }).getFields()) : [];
      for (const field of fields) if (!field.args.length) owners.set(field.name, [...owners.get(field.name) ?? [], type]);
    }
    return owners;
  }
}
