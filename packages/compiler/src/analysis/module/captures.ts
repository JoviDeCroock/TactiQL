/**
 * What an ad-hoc query's callback captures from around it: the values copied into its variables, and why one cannot
 * be.
 */
import { getNullableType, isInputObjectType, isListType, parseType, typeFromAST, type GraphQLField, type GraphQLInputObjectType, type GraphQLInputType } from 'graphql';
import type { Ast, Sync } from '../../checker/backend.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { Capture, FnNode, OperationMeta } from '../analysis-types.ts';
import { outermost, within } from '../analyze-functions.ts';
import { COMPUTED_KEY, PRESENCE, THIS_BINDING } from '../analyze-tables.ts';
import type { Edit } from '../analysis-results.ts';
import { CompiledImports } from './compiled-imports.ts';

export abstract class Captures extends CompiledImports {
  /** What each ad-hoc query's callback captures (see `adhocCaptures`). */
  private captures = new Map<string, Capture[]>();
  /** The names an `api.query()` callback reads from around the call that it uses whole, which are not copied (see `adhocCaptures`). */
  private capturedWhole = new Map<string, Map<string, Ast.Node>>();
  /** The `this` an `api.query()` callback reads that is copied at the call: the name of the copy, and each `this` to rename. */
  private thisReads = new Map<string, { name: string; nodes: Ast.Node[] }>();

  /**
   * A definition's parameter in its read, which is given the argument resolved by the
   * variables function: the names it binds, without defaults to evaluate a second time.
   */
  protected resolvedParamEdit(param: Ast.ParameterDeclaration): Edit {
    const start = param.getStart(this.sourceFile);
    if (param.name.kind === this.kind.Identifier) {
      const end = (param.type ?? param.questionToken ?? param.name).end;
      return { start, end: param.end, text: this.sourceFile.text.slice(start, end) };
    }
    return { start, end: param.end, text: `{ ${this.namesBound(param.name).map((name) => name.text).join(', ')} }` };
  }

  /**
   * What an ad-hoc query's callback reads from around the call that a statement could
   * change before the response is in, evaluated when the call is made and handed to the
   * read (see `capturesEdit`), so two calls in flight each read their own:
   * - a variable or parameter the callback reads only through property chains
   *   (`settings.limit`, `p.filter.done`): a copy of exactly those properties, as of the
   *   call (a property changed in place afterwards does not reach this call's read);
   * - one it uses otherwise (whole, through brackets, calling a method on it), declared
   *   with `let` or `var` or a parameter: its value as of the call, the object itself;
   * - a name the callback assigns, or a property it writes, stays live.
   */
  protected adhocCaptures(callback: FnNode): Capture[] {
    const known = this.captures.get(keyOf(callback));
    if (known) return known;
    const k = this.kind;
    const roots = new Map<string, { declaration: Ast.Node; whole: boolean; written: boolean; paths: string[][]; use?: Ast.Node }>();
    // The input type of each path that is a field argument read from an arguments object (by name, then path).
    const typed = new Map<string, GraphQLInputType>();
    const written = (node: Ast.Node): boolean => {
      const parent = node.parent;
      if (!parent) return false;
      if (parent.kind === k.BinaryExpression) {
        const binary = parent as Ast.BinaryExpression;
        return same(this.skipOuter(binary.left), node) && binary.operatorToken.kind >= k.FirstAssignment && binary.operatorToken.kind <= k.LastAssignment;
      }
      if (parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression) {
        const operator = (parent as Ast.PrefixUnaryExpression).operator;
        return operator === k.PlusPlusToken || operator === k.MinusMinusToken;
      }
      return parent.kind === k.DeleteExpression;
    };
    const chain = (node: Ast.Node): { top: Ast.Node; path: string[] } => {
      let top: Ast.Node = node;
      const path: string[] = [];
      for (let parent = top.parent; parent; parent = top.parent) {
        if (this.isWrapper(parent)) top = parent;
        else if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, top)) {
          path.push((parent as Ast.PropertyAccessExpression).name.text);
          top = parent;
        } else if (parent.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, top)) {
          const argument = (parent as Ast.ElementAccessExpression).argumentExpression;
          const key = this.literalKey(argument) ?? this.capturedKey(argument, callback);
          if (key === undefined) break;
          path.push(key);
          top = parent;
        } else break;
      }
      // A method called on the chain gets the object it is called on: the chain stops before it.
      if (path.length && top.parent?.kind === k.CallExpression && same((top.parent as Ast.CallExpression).expression, top)) path.pop();
      // `'wide' in flags`, `key in flags`: whether the key is there, as of the call.
      const test = top.parent;
      if (test?.kind === k.BinaryExpression && (test as Ast.BinaryExpression).operatorToken.kind === k.InKeyword && same((test as Ast.BinaryExpression).right, top)) {
        const left = (test as Ast.BinaryExpression).left;
        // `#offset in this`: a private name is copied under a key of its own (see `capturedCopy`).
        const key = left.kind === k.PrivateIdentifier ? (left as Ast.PrivateIdentifier).text : this.literalKey(left) ?? this.capturedKey(left, callback);
        if (key !== undefined) path.push(PRESENCE + key);
      }
      return { top, path };
    };
    // The paths read from the end of a chain: `[[]]` for the value itself, and through a const
    // the callback declares with it (`const { page } = settings; page.limit`) what is read of
    // the names it binds. Undefined when one of them is written or used in a way not followed.
    const declaredReads = (top: Ast.Node, depth: number): string[][] | undefined => {
      const declaration = top.parent;
      if (declaration?.kind !== k.VariableDeclaration || !same((declaration as Ast.VariableDeclaration).initializer, top)) return [[]];
      const variable = declaration as Ast.VariableDeclaration;
      const bound = this.patternBindings(variable.name);
      if (!bound || !this.isConstName(variable.name) || depth > 4) return this.patternPaths(variable.name);
      const out: string[][] = [];
      for (const { name, path } of bound) {
        const uses = this.usesOf(name).filter((use) => within(use, callback));
        // Not read at all: the copy needs nothing of it.
        for (const use of uses) {
          const inner = chain(use);
          if (written(inner.top) || (inner.top !== use && written(use))) return undefined;
          const deeper = declaredReads(inner.top, depth + 1);
          if (!deeper) return undefined;
          // Read whole: a value that is not an object is copied as is; an object would be the live one.
          if (!inner.path.length && deeper.some((names) => !names.length) && !this.isPrimitiveValue(use)) return undefined;
          out.push(...deeper.map((names) => [...path, ...inner.path, ...names]));
        }
      }
      return out.length ? out : this.patternPaths(variable.name);
    };
    // `this` where it is the instance or the object the call is made in (see `copiedThis`): copied like a name.
    const thisName = this.copiedThis(callback) ? this.binding(THIS_BINDING) : undefined;
    const thisNodes: Ast.Node[] = [];
    const visit = (node: Ast.Node): void => {
      const own = node.kind === k.ThisKeyword && !!thisName && this.thisOwner(node) === this.thisOwner(callback);
      if (own) thisNodes.push(node);
      if (own || (node.kind === k.Identifier && this.isValueReference(node))) {
        const declaration = own ? this.thisOwner(callback) : this.declarationOf(node);
        const kind = declaration?.kind;
        if (declaration && (own || (!within(declaration, callback) && (kind === k.VariableDeclaration || kind === k.BindingElement || kind === k.Parameter)))) {
          const name = own ? thisName! : (node as Ast.Identifier).text;
          let root = roots.get(name);
          if (!root) roots.set(name, (root = { declaration, whole: false, written: false, paths: [] }));
          // The longest chain of property reads from the name, with a name each: `settings.nested.size`,
          // `settings?.size`, `settings['size']`, `settings!.size`, `(settings as S).size`. The copy
          // keeps a null or undefined on the way, so an optional read stops where it stopped.
          const { top, path } = chain(node);
          if (written(top) || (top !== node && written(node))) {
            if (top === node) root.written = true;
            else root.whole = true;
            root.use ??= top;
          } else if (this.argumentObjectRead(top)) {
            // `query.todos(paging)`, `{ ...paging }`, `big ? large : small`: the arguments it holds, an input object or a list copied as deep as it is read.
            for (const { name: argument, type } of this.argumentObjectRead(top)!) {
              root.paths.push([...path, argument]);
              if (type) typed.set([name, ...path, argument].join('\u0000'), type);
            }
          } else {
            // `const { limit, nested: { size } } = settings`, `const page = settings.page`: what the
            // callback reads of the names it declares.
            const read = declaredReads(top, 0)?.map((names) => [...path, ...names]);
            // `const copy = settings`: the object itself.
            if (!read || read.some((names) => !names.length)) {
              root.whole = true;
              root.use ??= top.parent ?? top;
            } else root.paths.push(...read);
          }
        }
      }
      node.forEachChild(visit);
    };
    callback.body && visit(callback.body);
    const out: Capture[] = [];
    const whole = new Map<string, Ast.Node>();
    for (const [name, root] of [...roots].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (root.written) continue;
      if (!root.whole) out.push({ name, value: this.capturedCopy(name === thisName ? 'this' : name, root.paths, (path) => typed.get([name, ...path].join('\u0000'))) });
      else if (this.isMutableBinding(root.declaration)) out.push({ name, value: name });
      // Used whole, its properties are the live object's when the read runs: not hoisted from (see `checkHoist`).
      if (root.whole) whole.set(keyOf(root.declaration), root.use ?? root.declaration);
    }
    this.captures.set(keyOf(callback), out);
    this.capturedWhole.set(keyOf(callback), whole);
    // The read gets the copy under its own name: each `this` it reads becomes that name (see `capturesEdit`).
    if (thisName && roots.has(thisName) && !roots.get(thisName)!.whole) this.thisReads.set(keyOf(callback), { name: thisName, nodes: thisNodes });
    return out;
  }

  /**
   * The properties of an object that is an arguments object of a field read, or a side of
   * one (`query.todos(paging)`, `{ ...paging }`, `big ? large : small`): what the read
   * takes of it. Undefined when it is used otherwise, or its type is not a plain object.
   */
  private argumentObjectRead(node: Ast.Node): { name: string; type: GraphQLInputType | undefined }[] | undefined {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    let field: GraphQLField<unknown, unknown> | undefined;
    let at = node;
    for (let parent = at.parent; parent; at = parent, parent = at.parent) {
      if (this.isWrapper(parent)) continue;
      if (parent.kind === k.ConditionalExpression && !same((parent as Ast.ConditionalExpression).condition, at)) continue;
      if (parent.kind === k.BinaryExpression && (parent as Ast.BinaryExpression).operatorToken.kind === k.QuestionQuestionToken) continue;
      if (parent.kind === k.SpreadAssignment) {
        parent = parent.parent;
        at = parent;
        while (at.parent && this.isWrapper(at.parent)) at = at.parent;
        parent = at.parent;
      }
      if (parent?.kind !== k.CallExpression || !same((parent as Ast.CallExpression).arguments[0], at)) return undefined;
      const callee = this.skipOuter((parent as Ast.CallExpression).expression);
      if (callee.kind !== k.PropertyAccessExpression && callee.kind !== k.ElementAccessExpression) return undefined;
      const targets = this.resolve((callee as Ast.PropertyAccessExpression).expression).targets;
      if (!targets.length) return undefined;
      // The field's arguments: what each is copied as (see `inputCopy`).
      const name = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
        : this.literalKey((callee as Ast.ElementAccessExpression).argumentExpression);
      field = name === undefined ? undefined : this.schema.field(targets[0]!.set.type, name);
      break;
    }
    const type = this.checker.getNonNullableType(this.typeAt(node));
    if (!(type.flags & TypeFlags.Object) || this.checker.getIndexInfosOfType(type).length) return undefined;
    const names = this.checker.getPropertiesOfType(type).map((property) => property.name);
    return names.length ? names.map((name) => ({ name, type: field?.args.find((arg) => arg.name === name)?.type })) : undefined;
  }

  /**
   * The function or class member whose `this` a node sees: the nearest one around it
   * that is not an arrow function (arrows see the `this` around them), or the module.
   */
  protected thisOwner(node: Ast.Node): Ast.Node {
    const k = this.kind;
    let owner: Ast.Node = node.parent;
    while (owner.parent && owner.kind !== k.FunctionExpression && owner.kind !== k.FunctionDeclaration && owner.kind !== k.MethodDeclaration &&
      owner.kind !== k.Constructor && owner.kind !== k.GetAccessor && owner.kind !== k.SetAccessor && owner.kind !== k.PropertyDeclaration &&
      owner.kind !== k.ClassStaticBlockDeclaration) owner = owner.parent;
    return owner;
  }

  /**
   * Whether the `this` an `api.query()` callback reads is the one where the call is made,
   * and that is the instance of a class or an object literal: the callback is an arrow
   * function, in a method, an accessor, a constructor or a field of a class, or a method
   * or accessor of an object literal. Then what it reads of `this` is copied at the call,
   * as for a name around it. A `function` callback has its own `this`, which is what
   * api.query() calls it with; the `this` of a plain function or of the module is unknown.
   */
  protected copiedThis(callback: FnNode): boolean {
    return callback.kind === this.kind.ArrowFunction && this.copiesThis(this.thisOwner(callback));
  }

  /** Whether `this` in an arrow function given to api.query() in `owner` is copied at the call (see `copiedThis`). */
  protected copiesThis(owner: Ast.Node): boolean {
    const k = this.kind;
    if (owner.kind === k.PropertyDeclaration || owner.kind === k.Constructor || owner.kind === k.ClassStaticBlockDeclaration) return true;
    if (owner.kind !== k.MethodDeclaration && owner.kind !== k.GetAccessor && owner.kind !== k.SetAccessor) return false;
    const holder = owner.parent?.kind;
    return holder === k.ClassDeclaration || holder === k.ClassExpression || holder === k.ObjectLiteralExpression;
  }

  /**
   * A computed key of a captured object an `api.query()` callback reads (`flags[key]`,
   * `key in flags`) that is the same where the call is made: a name declared around the
   * call that the callback does not assign. Encoded as a path segment that `capturedCopy`
   * evaluates as an expression (`{ [key]: flags[key] }`).
   */
  private capturedKey(argument: Ast.Node, callback: FnNode): string | undefined {
    const k = this.kind;
    const node = this.skipOuter(argument);
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || within(declaration, callback)) return undefined;
    if (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement && declaration.kind !== k.Parameter) return undefined;
    const name = (declaration as Ast.VariableDeclaration).name;
    if (name.kind !== k.Identifier) return undefined;
    // Assigned in the callback, it is another key there than where the call is made.
    if (this.writesOf(name).some((write) => within('node' in write ? write.node : 'at' in write ? write.at : write.source, callback))) return undefined;
    return COMPUTED_KEY + (node as Ast.Identifier).text;
  }

  /**
   * Whether `node` reads a property of (or tests a key in) a name an `api.query()`
   * callback uses whole: the object is not copied at the call, so what the property is
   * when the read runs is not what it was then.
   */
  protected readsWholeCapture(node: Ast.Node, meta: OperationMeta): boolean {
    return !!this.wholeCaptureRead(node, meta);
  }

  /** The name and the whole use of it, when `node` reads a property of a name an `api.query()` callback uses whole. */
  private wholeCaptureRead(node: Ast.Node, meta: OperationMeta): { name: Ast.Node; use: Ast.Node } | undefined {
    if (meta.pages?.kind !== 'adhoc' || !within(node, meta.pages.page)) return undefined;
    this.adhocCaptures(meta.pages.page);
    const whole = this.capturedWhole.get(keyOf(meta.pages.page));
    if (!whole?.size) return undefined;
    const k = this.kind;
    let base = this.skipOuter(node);
    while (base.kind === k.PropertyAccessExpression || base.kind === k.ElementAccessExpression) base = this.skipOuter((base as Ast.PropertyAccessExpression).expression);
    if (base.kind !== k.Identifier && base.kind !== k.ThisKeyword) return undefined;
    const declaration = base.kind === k.ThisKeyword ? this.thisOwner(base) : this.declarationOf(base);
    const use = declaration && whole.get(keyOf(declaration));
    return use ? { name: base, use } : undefined;
  }

  /** A read of a name an `api.query()` callback uses whole, anywhere in `expression`. */
  protected wholeCaptureIn(expression: Ast.Node, meta: OperationMeta): { name: Ast.Node; use: Ast.Node } | undefined {
    const k = this.kind;
    let found: { name: Ast.Node; use: Ast.Node } | undefined;
    const visit = (node: Ast.Node) => {
      if (found || this.isFunctionBoundary(node)) return;
      if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) found = this.wholeCaptureRead(node, meta);
      else if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.InKeyword) found = this.wholeCaptureRead((node as Ast.BinaryExpression).right, meta);
      if (!found) node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** The names an object binding pattern (or a name) binds, each with the property path it reads. */
  private patternBindings(pattern: Ast.Node): { name: Ast.Identifier; path: string[] }[] | undefined {
    const k = this.kind;
    if (pattern.kind === k.Identifier) return [{ name: pattern as Ast.Identifier, path: [] }];
    if (pattern.kind !== k.ObjectBindingPattern) return undefined;
    const out: { name: Ast.Identifier; path: string[] }[] = [];
    for (const element of (pattern as Ast.ObjectBindingPattern).elements) {
      if (element.dotDotDotToken || element.initializer || !element.name) return undefined;
      const key = element.propertyName ? this.nameOfProperty(element.propertyName) : element.name.kind === k.Identifier ? (element.name as Ast.Identifier).text : undefined;
      const inner = key === undefined ? undefined : this.patternBindings(element.name);
      if (!inner) return undefined;
      out.push(...inner.map(({ name, path }) => ({ name, path: [key!, ...path] })));
    }
    return out;
  }

  /** Whether a value is a string, a number, a boolean, a bigint, a symbol, null or undefined: copying it copies all of it. */
  protected isPrimitiveValue(node: Ast.Node): boolean {
    return this.primitiveType(this.typeAt(node));
  }

  /** Whether values of a type are strings, numbers, booleans, bigints, symbols, enums, null or undefined. */
  protected primitiveType(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const primitive = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike |
      TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void | TypeFlags.EnumLike;
    return members.every((member) => !!(member.flags & primitive));
  }

  /**
   * The property paths an object binding pattern reads of what it destructures, or
   * undefined when it may read any (a rest element, a computed key, an array pattern,
   * which iterates).
   */
  private patternPaths(pattern: Ast.Node): string[][] | undefined {
    const k = this.kind;
    if (pattern.kind === k.Identifier) return [[]];
    if (pattern.kind !== k.ObjectBindingPattern) return undefined;
    const out: string[][] = [];
    for (const element of (pattern as Ast.ObjectBindingPattern).elements) {
      if (element.dotDotDotToken) return undefined;
      const name = element.name;
      const key = element.propertyName ? this.nameOfProperty(element.propertyName) : name?.kind === k.Identifier ? (name as Ast.Identifier).text : undefined;
      const inner = key === undefined || !name ? undefined : this.patternPaths(name);
      if (!inner) return undefined;
      out.push(...inner.map((names) => [key!, ...names]));
    }
    return out;
  }

  /** A printed GraphQL input type (`[ID!]!`) of the schema. */
  protected inputTypeOf(type: string): GraphQLInputType | undefined {
    try {
      return typeFromAST(this.schema.schema, parseType(type)) as GraphQLInputType | undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * An expression that copies the value of `expression` as far as a GraphQL input type
   * reads it: an input object field by field, a list item by item (a single value is a
   * list of one, which it is left as), a scalar or an enum value as it is. A value that
   * is null or undefined is kept. Undefined below a type already being copied (a type
   * that holds itself): copied as it is from there.
   */
  protected inputCopy(expression: string, type: GraphQLInputType | undefined, seen: readonly string[] = []): string {
    if (!type) return expression;
    const nullable = getNullableType(type) as GraphQLInputType;
    const depth = seen.length;
    if (isListType(nullable)) {
      const item = `$tactiql_item${depth}`;
      const inner = this.inputCopy(item, nullable.ofType as GraphQLInputType, seen);
      const atomic = /^[\w$.]+$/.test(expression) ? expression : `(${expression})`;
      return inner === item ? `(Array.isArray(${atomic}) ? [...${atomic}] : ${atomic})`
        : `(Array.isArray(${atomic}) ? ${atomic}.map((${item}) => ${inner}) : ${this.inputCopy(atomic, nullable.ofType as GraphQLInputType, seen)})`;
    }
    if (!isInputObjectType(nullable)) return expression;
    // A type that holds itself (`input Filter { and: [Filter!] }`): copied by a function that calls itself, as deep as
    // the value goes. An object met again inside itself (which JSON cannot send) is kept as it is.
    const copier = (name: string) => `$tactiql_copy_${name}`;
    if (seen.includes(nullable.name)) return `${copier(nullable.name)}(${expression}, $tactiql_in_${nullable.name})`;
    const atomic = /^[\w$.]+$/.test(expression) ? expression : `(${expression})`;
    if (!this.inputRecurs(nullable)) {
      const fields = Object.values(nullable.getFields()).map((field) =>
        `${field.name}: ${this.inputCopy(`${atomic}.${field.name}`, field.type, [...seen, nullable.name])}`);
      return `(${atomic} == null ? ${atomic} : { ${fields.join(', ')} })`;
    }
    const value = `$tactiql_value${depth}`;
    const within = `$tactiql_in_${nullable.name}`;
    const fields = Object.values(nullable.getFields()).map((field) =>
      `${field.name}: ${this.inputCopy(`${value}.${field.name}`, field.type, [...seen, nullable.name])}`);
    // `within`: the objects the copy is inside of, the outermost first; each call of the function names its own.
    return `(function ${copier(nullable.name)}(${value}, $tactiql_outer) { if (${value} == null || $tactiql_outer.includes(${value})) return ${value}; ` +
      `const ${within} = [...$tactiql_outer, ${value}]; return { ${fields.join(', ')} }; })(${expression}, [])`;
  }

  /** Whether an input object type holds itself, through its fields and lists (`input Filter { and: [Filter!] }`). */
  private inputRecurs(type: GraphQLInputObjectType): boolean {
    const visited = new Set<string>();
    const reaches = (current: GraphQLInputType): boolean => {
      let named = getNullableType(current) as GraphQLInputType;
      while (isListType(named)) named = getNullableType(named.ofType) as GraphQLInputType;
      if (!isInputObjectType(named)) return false;
      if (named.name === type.name) return true;
      if (visited.has(named.name)) return false;
      visited.add(named.name);
      return Object.values(named.getFields()).some((field) => reaches(field.type));
    };
    return Object.values(type.getFields()).some((field) => reaches(field.type));
  }

  /**
   * An expression that copies the properties at `paths` of `base` as they are now, in the
   * same nesting: `{ limit: settings.limit, nested: { size: settings.nested.size } }`. A
   * value that is null or undefined on the way is kept as it is (the read finds it so).
   */
  private capturedCopy(
    base: string, paths: readonly (readonly string[])[], typeAt?: (path: readonly string[]) => GraphQLInputType | undefined, prefix: readonly string[] = [],
  ): string {
    // A key tested with `in` (`PRESENCE`) is copied only when it is there, so `in` finds the same.
    const tested = new Set(paths.filter((path) => path.length === 1 && path[0]!.startsWith(PRESENCE)).map((path) => path[0]!.slice(PRESENCE.length)));
    const ends = new Set(paths.filter((path) => path.length === 1 && !path[0]!.startsWith(PRESENCE)).map((path) => path[0]!));
    for (const key of tested) ends.add(key);
    const deeper = new Map<string, string[][]>();
    for (const [head, ...rest] of paths) {
      if (!rest.length || ends.has(head!)) continue;
      if (!deeper.has(head!)) deeper.set(head!, []);
      deeper.get(head!)!.push(rest);
    }
    // A name that is not an identifier (`'max-limit'`), and `__proto__`, which a literal would make the prototype.
    const plain = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name) && name !== '__proto__';
    const heads = [...new Set(paths.map((path) => (path[0]!.startsWith(PRESENCE) ? path[0]!.slice(PRESENCE.length) : path[0]!)))];
    const entries = heads.map((head) => {
      // `flags[key]`: the key is an expression, evaluated where the call is made like the copy.
      const computed = head.startsWith(COMPUTED_KEY) ? head.slice(COMPUTED_KEY.length) : undefined;
      // `this.#offset` is read as it is, and kept under the key "#offset", which the read reads (see `capturesEdit`).
      const member = computed !== undefined ? `${base}[${computed}]` : plain(head) || head.startsWith('#') ? `${base}.${head}` : `${base}[${JSON.stringify(head)}]`;
      const key = computed !== undefined ? `[${computed}]` : plain(head) ? head : `[${JSON.stringify(head)}]`;
      // A field argument that is an input object or a list: copied as deep as the query reads it (see `inputCopy`).
      const leaf = ends.has(head) ? this.inputCopy(member, typeAt?.([...prefix, head])) : undefined;
      const entry = `${key}: ${leaf ?? this.capturedCopy(member, deeper.get(head)!, typeAt, [...prefix, head])}`;
      if (!tested.has(head)) return entry;
      const name = computed ?? (head.startsWith('#') ? head : JSON.stringify(head));
      return `...(${name} in ${base} ? { ${entry} } : {})`;
    });
    const copy = `${base} == null ? ${base} : { ${entries.join(', ')} }`;
    return /[.[]/.test(base) ? `(${copy})` : copy;
  }

  /** An identifier that names a value where it stands: not a property name, a key or a label. */
  protected isValueReference(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return false;
    if (parent.kind === k.PropertyAccessExpression) return !same((parent as Ast.PropertyAccessExpression).name, node);
    if (parent.kind === k.PropertyAssignment) return !same((parent as Ast.PropertyAssignment).name, node);
    // A name declared is not one read; what it is initialized with, or defaults to, is.
    if (parent.kind === k.BindingElement) {
      return !same((parent as Ast.BindingElement).name, node) && !same((parent as Ast.BindingElement).propertyName, node);
    }
    if (parent.kind === k.VariableDeclaration || parent.kind === k.Parameter || parent.kind === k.MethodDeclaration ||
        parent.kind === k.PropertyDeclaration || parent.kind === k.PropertySignature || parent.kind === k.GetAccessor || parent.kind === k.SetAccessor) {
      return !same((parent as Ast.VariableDeclaration).name, node);
    }
    if (parent.kind === k.LabeledStatement || parent.kind === k.BreakStatement || parent.kind === k.ContinueStatement) return false;
    if (parent.kind === k.TypeReference || parent.kind === k.QualifiedName || parent.kind === k.TypeQuery) return false;
    if (parent.kind === k.JsxAttribute) return false;
    return true;
  }

  /** A binding that can hold another value later: declared with `let` or `var`, or a parameter. */
  private isMutableBinding(declaration: Ast.Node): boolean {
    const k = this.kind;
    if (declaration.kind === k.Parameter) return true;
    if (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement) return false;
    let node: Ast.Node | undefined = declaration;
    while (node && node.kind === k.BindingElement) node = node.parent?.parent;
    if (node?.kind === k.Parameter) return true;
    if (node?.kind !== k.VariableDeclaration) return false;
    return !this.isConstName((declaration as Ast.VariableDeclaration).name);
  }

  /** Hands an ad-hoc query's read the values its call captured: `(query) =>` becomes `(query, { limit }) =>`. */
  protected capturesEdit(callback: FnNode): Edit[] {
    const captured = this.adhocCaptures(callback);
    const first = callback.parameters[0];
    if (!captured.length || !first) return [];
    const object = `{ ${captured.map(({ name }) => name).join(', ')} }`;
    // `this.limit` reads the copy: `$tactiqlThis.limit`.
    const copied = this.thisReads.get(keyOf(callback));
    const renamed: Edit[] = (copied?.nodes ?? []).map((node) => ({ start: node.getStart(this.sourceFile), end: node.end, text: copied!.name }));
    // A private name of the copy is a key of it: `this.#offset` reads `$tactiqlThis["#offset"]`, `#offset in this` is `"#offset" in $tactiqlThis`.
    const k = this.kind;
    for (const node of copied?.nodes ?? []) {
      let at = node;
      while (at.parent && this.isWrapper(at.parent)) at = at.parent;
      const parent = at.parent;
      if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, at) &&
          (parent as Ast.PropertyAccessExpression).name.kind === k.PrivateIdentifier) {
        const name = (parent as Ast.PropertyAccessExpression).name;
        const optional = this.sourceFile.text.slice(at.end, name.getStart(this.sourceFile)).includes('?.');
        renamed.push({ start: at.end, end: name.end, text: `${optional ? '?.' : ''}[${JSON.stringify(this.text(name))}]` });
      } else if (parent?.kind === k.BinaryExpression && (parent as Ast.BinaryExpression).operatorToken.kind === k.InKeyword &&
          same((parent as Ast.BinaryExpression).right, at) && (parent as Ast.BinaryExpression).left.kind === k.PrivateIdentifier) {
        const left = (parent as Ast.BinaryExpression).left;
        renamed.push({ start: left.getStart(this.sourceFile), end: left.end, text: JSON.stringify(this.text(left)) });
      }
    }
    const before = this.sourceFile.text.slice(callback.getStart(this.sourceFile), first.getStart(this.sourceFile));
    // `query => ...`, without parentheses.
    if (!before.includes('(')) return [{ start: first.getStart(this.sourceFile), end: first.end, text: `(${this.text(first)}, ${object})` }, ...renamed];
    return [{ start: first.end, end: first.end, text: `, ${object}` }, ...renamed];
  }
}
