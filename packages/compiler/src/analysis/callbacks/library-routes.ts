/**
 * Where in a library call's types the data goes: the keys a call writes, the holder a function is given back in, which
 * parameter's data a callback is called with (`typeRoutes`).
 */
import type { CallLike, Input, Value } from '../analysis-types.ts';
import { RENDER_HOOKS } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { CallInputs } from './call-inputs.ts';
import type { KeyCall } from './key-call.ts';

/** A path as lodash reads it, its brackets as segments: `list[0].text` is `list.0.text`, `row['text']` is `row.text`. */
export function pathText(text: string): string {
  return text.replace(/\[(\d+)\]/g, '.$1').replace(/\[(['"])(.*?)\1\]/g, '.$2').replace(/^\./, '');
}

export abstract class LibraryRoutes extends CallInputs {
  /**
   * For `libraryKeys`: the keys a call names that it writes, not reads: a name of what the call gives back (`owner` of
   * remeda's `addProp(todo, 'owner', viewer)`), or of another value it is given. Taken out of both: that the data has no
   * field of that name is no mistake. Where the data itself is what the call gives back there (`viewer`, also of ramda's
   * `assoc('author', viewer, todo)`), what is read of the result is read of two pieces of data, which no type ties to where
   * they came from: TACTIQL1352, with the object to write in place of the call, unless the call is followed as that object
   * (`keyedWrite`). True when nothing more is to say of the names.
   */
  protected writtenKey(c: KeyCall, node: Ast.CallExpression, callee: string): boolean {
    // (Followed as the object it makes, its value and the data beside it alike.)
    if (this.keyedWrite(node)) return true;
    const { item, typenames, names, unfielded } = c;
    const data = c.input.expression;
    const { TypeFlags } = this.host.backend.sync;
    const within = (type: Sync.Type, path: readonly string[]): Sync.Type | undefined => {
      let at: Sync.Type | undefined = type;
      for (const name of path) {
        const holder: Sync.Type | undefined = at && this.withoutNullish(at);
        if (!holder || !(holder.flags & (TypeFlags.Object | TypeFlags.UnionOrIntersection)) || this.facts.isList(holder)) return undefined;
        at = this.facts.propertyType(holder, name);
      }
      return at;
    };
    const ofData = (type: Sync.Type | undefined) => !!type && this.facts.direct(this.withoutNullish(type)).some((typename) => typenames.includes(typename));
    const result = this.typeAt(node);
    const others = node.arguments.filter((argument) => argument.kind !== this.kind.SpreadElement && !(argument.pos <= data.pos && data.end <= argument.end));
    for (const name of [...names.keys(), ...unfielded.keys()]) {
      const path = name.split('.');
      const given = within(result, path);
      if (ofData(given) && !ofData(within(item, path))) {
        const base = others.find((argument) => this.facts.direct(this.withoutNullish(this.typeAt(argument))).length > 0);
        const written = path.length === 1 && /^[A-Za-z_$][\w$]*$/.test(name) ? `${name}: ${this.shortText(data)}` : undefined;
        const fix = base && written ? `, { ...${this.isPlainOperand(this.skipOuter(base)) ? this.shortText(base) : `(${this.shortText(base)})`}, ${written} }` : '';
        this.report('error', codes.libraryAny, data,
          `"${callee}" puts "${this.shortText(data)}" under "${name}" of what it gives back, and the compiler cannot tell which data a field read of that ` +
            `comes from, so it would be missing at run time. Write the object in place of the call${fix}: what is read of it is then followed.`,
          { recipe: 'write-the-object' });
        return true;
      }
      if (!c.fielded(name) && (within(result, path.slice(0, 1)) ?? others.map((argument) => within(this.typeAt(argument), path.slice(0, 1))).find((type) => !!type))) {
        unfielded.delete(name);
        names.delete(name);
      }
    }
    return false;
  }

  /**
   * For `libraryKeys`: data inside a value the code made (`Object.fromEntries(todos.map((t) => [t.id, { t }]))`, `[...map.values()]`,
   * a list a call made that a package types loosely) handed to a package call that is also given a path written out, at a
   * position where an overload of the call takes a key of what it is given (`map(rows, 't.text')`): where the compiler does
   * not follow the path through what holds the data, the field it reaches is not fetched, so it is said (TACTIQL1352), with
   * the path read in a function written in its place, or read here where the call takes no function there (`get`).
   */
  protected unroutedHolder(node: CallLike, input: Input): boolean {
    const k = this.kind;
    if (node.kind !== k.CallExpression || input.name !== undefined || input.held || input.nested?.length) return false;
    const written = this.skipOuter(this.writtenValue(input.expression));
    // (A value written as a call or a list; or a `let` or a member of a value that holds the data, not a parameter's, which
    // its caller hands the data and is told of there.)
    const variable = written.kind === k.CallExpression || written.kind === k.ArrayLiteralExpression ? undefined : this.madeVariable(written);
    if (written.kind !== k.CallExpression && written.kind !== k.ArrayLiteralExpression && !variable) return false;
    // (Not what a call given the data made of it, `omitBy(todo, fn)`, but a box of it under keys, `Object.groupBy(todos, fn)`.)
    if (this.copiedFromData(written, this.withoutNullish(this.typeAt(input.expression)))) return false;
    const call = node as Ast.CallExpression;
    const callee = this.withoutNullish(this.typeAt(call.expression));
    const overloads = this.facts.callSignaturesOf(callee);
    const keyed = (index: number) => overloads.some((signature) => {
      const own = new Set<number>(signature.typeParameters ?? []);
      return own.size > 0 && index < signature.parameters.length && this.keyPosition(this.facts.parameterType(signature, index), own, 0);
    });
    const pathOf = (argument: Ast.Node): string | undefined => {
      const value = this.skipOuter(argument);
      if (value.kind === k.ArrayLiteralExpression) {
        const texts = (value as Ast.ArrayLiteralExpression).elements.map((each) => this.literalKey(each));
        return texts.length && texts.every((text) => text !== undefined) ? texts.join('.') : undefined;
      }
      return value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral ? (value as Ast.StringLiteral).text : undefined;
    };
    // (Or a path the program makes, a template or a string known when it runs, `prefix + '.text'`: said as written.)
    const madePath = (argument: Ast.Node): boolean => {
      const value = this.skipOuter(argument);
      if (value.kind === k.TemplateExpression) return true;
      return [k.Identifier, k.BinaryExpression, k.PropertyAccessExpression, k.ElementAccessExpression, k.CallExpression].includes(value.kind) &&
        this.unionMembers([this.withoutNullish(this.typeAt(value))]).every((member) => !!(member.flags & this.host.backend.sync.TypeFlags.StringLike));
    };
    const index = call.arguments.findIndex((argument, at) => at !== input.index && (pathOf(argument) !== undefined || madePath(argument)) && keyed(at));
    if (index < 0) return false;
    let item = this.withoutNullish(this.typeAt(input.expression));
    for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
    if (this.facts.direct(item).length) return false;
    const typenames = this.heldTypenames(this.withoutNullish(this.typeAt(input.expression)));
    if (!typenames.length) return false;
    const argument = call.arguments[index]!;
    if (this.reportedKeys.has(keyOf(argument))) return true;
    this.reportedKeys.add(keyOf(argument));
    const pathWritten = pathOf(argument);
    const access = pathWritten === undefined ? '.<path>' : pathText(pathWritten).split('.').map((segment) =>
      /^\d+$/.test(segment) ? `[${segment}]` : /^[A-Za-z_$][\w$]*$/.test(segment) ? `.${segment}` : `[${JSON.stringify(segment)}]`).join('');
    // (A function where an overload of the call takes one there, `map(rows, (item) => ...)`; else the path read here.)
    const takesFunction = overloads.some((signature) => index < signature.parameters.length &&
      this.unionMembers([this.withoutNullish(this.facts.parameterType(signature, index))]).some((member) => this.facts.callSignaturesOf(member).length > 0));
    const text = this.shortText(input.expression);
    const operand = this.skipOuter(input.expression);
    // A `let` the code sets again (`let state = { ... }; if (more) state = { ... }`): neither the path nor a read written in
    // its place is followed through what it holds; through a const set once, a conditional for the other value, both are.
    const writes = variable && !this.isConstName(variable.name) ? this.writesOf(variable.name) : [];
    if (variable && writes.length) {
      const name = this.text(variable.name);
      const later = writes.find((write) => write.kind === 'value');
      const initial = this.text(variable.initializer!).replace(/\s+/g, ' ');
      const set = later?.kind === 'value' ? this.text(later.node).replace(/\s+/g, ' ') : '<the value it is set to>';
      this.report('error', codes.libraryAny, argument,
        `Cannot tell which fields "${this.calleeText(node)}" reads on "${text}": it holds ${typenames.join(' or ')} data inside objects or lists the code made, ` +
          `in "${name}", a let the code sets again, and the compiler does not follow a path through what a let holds, so the field it reaches is ` +
          `not fetched and would be missing at run time. Set it once, in a const: const ${name} = <condition> ? ${set} : ${initial}. ` +
          `Write the condition it is set again under in place of <condition>${later ? '' : ', and the value it is set to'}.`,
        { recipe: 'const-set-once' });
      return true;
    }
    const fix = takesFunction ? `(item) => item${access}` : `${this.isPlainOperand(operand) || operand.kind === k.ArrayLiteralExpression ? text : `(${text})`}${access}`;
    this.report('error', codes.libraryAny, argument,
      `Cannot tell which fields "${this.calleeText(node)}" reads on "${text}": it holds ${typenames.join(' or ')} data inside objects or lists the code made, ` +
        `and the compiler does not follow the path ${pathWritten === undefined ? `"${this.shortText(argument)}"` : `'${pathWritten}'`} through them to it, so the field it reaches is not fetched and would be ` +
        `missing at run time. ${takesFunction ? `Read the path in a function written in place of the string: ${fix}` : `Read the path here, in place of the call: ${fix}`}` +
        `${pathWritten === undefined ? '. Write the path it names, a field at its end, in place of <path>' : ''}.`,
      { recipe: 'read-the-path-here' });
    return true;
  }

  /**
   * Whether a value is what a call given schema data made of it (`madeOfData`, `omitBy(todo, fn)`), which is read from the
   * data there: not a box of that data under keys (`Object.groupBy(todos, fn)`, see `keyedBox`), nor what a render hook
   * returns of the function it is given beside the data (`useMemo(() => ({ list: todos }), [todos])`).
   */
  protected copiedFromData(written: Ast.Node, type: Sync.Type): boolean {
    if (!this.madeOfData(written) || this.keyedBox(written, type)) return false;
    return !RENDER_HOOKS.has(this.hookName((written as Ast.CallExpression).expression) ?? '');
  }

  /**
   * Whether what a call given schema data made of it is a box of that data under keys (`Object.groupBy(todos, fn)`, typed
   * `Partial<Record<string, Todo[]>>`): an object, not a list, the data or a part of it, that holds the objects the call
   * was given (not their fields' values, `omitBy(todo, fn)`) at an index signature.
   */
  protected keyedBox(made: Ast.Node, type: Sync.Type): boolean {
    if (made.kind !== this.kind.CallExpression || !(type.flags & this.host.backend.sync.TypeFlags.Object) || this.facts.isList(type) ||
      this.facts.direct(type).length || this.partOfSchemaType(type).length) return false;
    const given = (made as Ast.CallExpression).arguments.flatMap((argument) => {
      let item = this.withoutNullish(this.typeAt(argument));
      for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
      return this.facts.direct(item);
    });
    return this.checker.getIndexInfosOfType(type).some((info) => {
      let item = this.withoutNullish(info.valueType);
      for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
      return this.facts.direct(item).some((typename) => given.includes(typename));
    });
  }

  /**
   * Whether a value is what a call given schema data itself made of it (`omitBy(todo, fn)`, `keyBy(todos, 'id')`): what is
   * read of it is followed from the data there, not as a holder the code made around the data.
   */
  protected madeOfData(written: Ast.Node): boolean {
    return written.kind === this.kind.CallExpression && (written as Ast.CallExpression).arguments.some((argument) => {
      let item = this.withoutNullish(this.typeAt(argument));
      for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
      if (this.facts.direct(item).length > 0) return true;
      // (Or data typed with some of its fields, a prop `Pick<Todo, 'author'>`: a value the code did not make here.)
      const value = this.skipOuter(this.writtenValue(argument));
      return value.kind !== this.kind.CallExpression && value.kind !== this.kind.ArrayLiteralExpression && value.kind !== this.kind.ObjectLiteralExpression &&
        value.kind !== this.kind.NewExpression && this.heldTypenames(item).length > 0;
    });
  }

  /**
   * For `libraryKeys`: whether a call may name a path that starts at the member `name` of an object handed to it: one
   * written out (`get({ row: todo }, 'row.text')`, `['row', 'text']`, `'0.row.text'`, `'row[0]'`), a template whose head
   * reaches it (`row.details.${key}`), or a string the compiler cannot read (`key + '.text'`, a parameter typed string),
   * which may name any. Then the paths are read through the object: each selects a field, leaves the data, or is said.
   */
  protected pathsThrough(call: Ast.CallExpression, name: string): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const starts = (text: string) => pathText(text).split('.').find((segment) => !/^\d+$/.test(segment)) === name;
    const visit = (value: Ast.Node, depth: number): boolean => {
      const node = this.skipOuter(value);
      const text = this.literalKey(node);
      if (text !== undefined) return starts(text);
      if (node.kind === k.TemplateExpression) {
        const head = (node as Ast.TemplateExpression).head.text;
        const reached = pathText(head).split('.');
        return reached.length < 2 || starts(head);
      }
      if (depth > 2) return false;
      if (node.kind === k.ArrayLiteralExpression) return (node as Ast.ArrayLiteralExpression).elements.some((each) => visit(each, depth + 1));
      if (node.kind === k.ObjectLiteralExpression) {
        return (node as Ast.ObjectLiteralExpression).properties.some((property) =>
          property.kind === k.PropertyAssignment && visit((property as Ast.PropertyAssignment).initializer, depth + 1));
      }
      if (depth > 0 || (node.kind !== k.Identifier && node.kind !== k.BinaryExpression && node.kind !== k.PropertyAccessExpression &&
        node.kind !== k.ElementAccessExpression && node.kind !== k.CallExpression)) return false;
      // (A string known only when the program runs, or one of literals its type names.)
      const type = this.withoutNullish(this.typeAt(node));
      const members = this.unionMembers([type]);
      if (members.every((member) => member.isStringLiteralType())) return members.some((member) => starts((member as Sync.StringLiteralType).value));
      return !!(type.flags & TypeFlags.String);
    };
    return call.arguments.some((argument) => visit(argument, 0));
  }

  /**
   * For `libraryKeys`: the ways from a value the code made to the data of `typenames` it holds, a few members down, as
   * `heldWithin` finds the data (`[['row']]` for `{ row: todo }` and for `todos.map((todo) => ({ row: todo }))`).
   */
  /**
   * For `libraryKeys`: the ways through the type of a value the code made around the data to the data of `typenames`, a
   * few members down: a property by its name (`{ data: { list: Todo[] } }` is `[['data', 'list']]`), an index signature by
   * any name, `*` (`Partial<Record<string, Todo[]>>`, what `Object.groupBy` returns, is `[['*']]`), and a list's or a tuple's
   * items by nothing, as `toData` leaves digits out. Not through a function or a method: a path does not call one.
   */
  protected typeRoutes(type: Sync.Type, typenames: readonly string[], depth = 0, path: readonly string[] = []): string[][] {
    const { TypeFlags, SymbolFlags } = this.host.backend.sync;
    const plain = this.withoutNullish(type);
    if (this.facts.direct(plain).some((typename) => typenames.includes(typename))) return [[...path]];
    if (depth > 4 || !this.heldTypenames(plain).some((typename) => typenames.includes(typename))) return [];
    if (plain.flags & TypeFlags.Union) return (plain as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => this.typeRoutes(member, typenames, depth, path));
    if (!(plain.flags & TypeFlags.Object) || this.facts.direct(plain).length || this.facts.callSignaturesOf(plain).length) return [];
    if (this.facts.isList(plain)) return this.listItemTypes(plain).flatMap((item) => this.typeRoutes(item, typenames, depth + 1, path));
    const properties = this.facts.mayHold(this.checker.getPropertiesOfType(plain).filter((property) => !(property.flags & SymbolFlags.Method)));
    const types = this.facts.typesOfSymbols(properties);
    return [
      ...properties.flatMap((property, index) => this.typeRoutes(types[index]!, typenames, depth + 1, [...path, property.name])),
      ...this.checker.getIndexInfosOfType(plain).flatMap((info) => this.typeRoutes(info.valueType, typenames, depth + 1, [...path, '*'])),
    ];
  }

  /** For `libraryKeys`: whether a name or a member of one is a value whose members the compiler knows (`state.data.list`). */
  protected knownMembers(expression: Ast.Node): boolean {
    const k = this.kind;
    const value = this.skipOuter(expression);
    if (value.kind !== k.PropertyAccessExpression && value.kind !== k.ElementAccessExpression && value.kind !== k.Identifier) return false;
    const made = this.resolve(expression);
    return !made.param && !!(made.members || made.lazy);
  }

  /**
   * For `unroutedHolder`: the variable a name, or a member of one, is, where the code made what it is declared with (`let
   * state = { data: { list: todos } }`, `state.data.list`): not a parameter, nor what is taken out of one (`const { todo } =
   * props`), whose caller hands the data and is told of it there.
   */
  private madeVariable(expression: Ast.Node): Ast.VariableDeclaration | undefined {
    const k = this.kind;
    let at = this.skipOuter(expression);
    while (at.kind === k.PropertyAccessExpression || at.kind === k.ElementAccessExpression) at = this.skipOuter((at as Ast.PropertyAccessExpression).expression);
    if (at.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(at);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !variable.initializer) return undefined;
    const value = this.skipOuter(variable.initializer);
    return [k.ObjectLiteralExpression, k.ArrayLiteralExpression, k.CallExpression, k.NewExpression].includes(value.kind) ? variable : undefined;
  }

  /** Each way once (see `typeRoutes`, `heldRoutes`). */
  protected uniqueRoutes(routes: readonly (readonly string[])[]): string[][] {
    const seen = new Map<string, string[]>();
    for (const route of routes) if (!seen.has(route.join('.'))) seen.set(route.join('.'), [...route]);
    return [...seen.values()];
  }

  protected heldRoutes(value: Value, typenames: readonly string[], at: Ast.Node, depth = 0, path: readonly string[] = []): string[][] {
    const found: string[][] = this.compatible(value.targets, typenames).length ? [[...path]] : [];
    if (depth > 3) return found;
    for (const name of new Set([...(value.members?.keys() ?? []), ...(value.lazy?.keys() ?? [])])) {
      found.push(...this.heldRoutes(this.memberOf(value, name, at, undefined), typenames, at, depth + 1, [...path, name]));
    }
    return found;
  }

  /**
   * The arguments of a call of a library function that name keys its result leaves out: those at a parameter typed by a
   * type parameter that the declared result takes only as the keys `Omit` or `Exclude` remove (lodash's
   * `omit<T, K extends PropertyName[]>(object: T, ...paths: K): Pick<T, Exclude<keyof T, K[number]>>`, or `Omit<T, K>`). The
   * function copies what it is given without them, so it reads none of the fields they name. Read from the declaration's
   * syntax, the overload the checker resolved.
   */
  protected leftOutArguments(call: Ast.CallExpression, declaration: Ast.Node): Ast.Node[] {
    const k = this.kind;
    const signature = declaration as Ast.SignatureDeclaration;
    const result = signature.type;
    if (!result || !signature.typeParameters?.length || !signature.parameters) return [];
    const typeNames = new Set(signature.typeParameters.map((parameter) => parameter.name.text));
    // The type parameters a type node names.
    const named = (node: Ast.Node, into: Set<string>): Set<string> => {
      if (node.kind === k.TypeReference) {
        const name = (node as Ast.TypeReferenceNode).typeName;
        if (name.kind === k.Identifier && typeNames.has((name as Ast.Identifier).text)) into.add((name as Ast.Identifier).text);
      }
      node.forEachChild((child) => { named(child, into); });
      return into;
    };
    // Where each type parameter is taken in the result: as the keys `Omit`/`Exclude` remove, or anywhere else.
    const removed = new Set<string>();
    const kept = new Set<string>();
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.TypeReference) {
        const reference = node as Ast.TypeReferenceNode;
        const name = reference.typeName.kind === k.Identifier ? (reference.typeName as Ast.Identifier).text : '';
        const args = reference.typeArguments ?? [];
        if ((name === 'Omit' || name === 'Exclude') && args.length === 2) {
          visit(args[0]!);
          named(args[1]!, removed);
          return;
        }
        if (typeNames.has(name)) kept.add(name);
      }
      node.forEachChild((child) => { visit(child); });
    };
    visit(result);
    const leftOut = new Set([...removed].filter((name) => !kept.has(name)));
    if (!leftOut.size) return [];
    const out: Ast.Node[] = [];
    signature.parameters.forEach((parameter, index) => {
      if (!parameter.type || ![...named(parameter.type, new Set())].some((name) => leftOut.has(name))) return;
      out.push(...(parameter.dotDotDotToken ? call.arguments.slice(index) : call.arguments.slice(index, index + 1)));
    });
    return out;
  }

  /**
   * Where the result of a call of code out of sight asks for a value by a string typed `string`, which nothing ties to what
   * the call was given, and gives back what it finds there (formik's `useFormik(...)`, whose `getFieldProps('text')` and
   * `getFieldMeta('text')` hand back the value at that name): a member of the result called with a string at a parameter
   * typed `string`, that returns an object with a property typed any or by its own type parameter (`FieldInputProps<any>`'s
   * `value`, `FieldMetaProps<Value>`'s): the value it found. A
   * member that takes a name and gives back no value of it (`setFieldValue('done', true)`, `getFieldHelpers`) is not one.
   * The result as the call gives it (`useFormik(...).getFieldProps('text')`), held in a const (`formik.getFieldProps`) or
   * destructured (`const { getFieldProps } = useFormik(...)`), its uses found in this module. Each member call, with the
   * strings it is given (undefined where one is not written out).
   */
  protected keyedByString(call: Ast.CallExpression): { at: Ast.CallExpression; keys: (string | undefined)[] }[] {
    const k = this.kind;
    const TypeFlags = this.host.backend.sync.TypeFlags;
    const out: { at: Ast.CallExpression; keys: (string | undefined)[] }[] = [];
    const asks = (member: Ast.CallExpression, type: Sync.Type): void => {
      const keys: (string | undefined)[] = [];
      for (const signature of this.facts.callSignaturesOf(this.withoutNullish(type))) {
        const own = signature.typeParameters ?? [];
        const returned = this.withoutNullish(this.checker.getReturnTypeOfSignature(signature));
        const gives = this.checker.getPropertiesOfType(returned).some((property) =>
          this.unionMembers([this.checker.getTypeOfSymbol(property)]).some((each) => !!(each.flags & TypeFlags.Any) || own.includes(each.id)));
        if (!gives) continue;
        member.arguments.forEach((argument, index) => {
          if (argument.kind === k.SpreadElement) return;
          if (!this.unionMembers([this.facts.parameterType(signature, index)]).some((each) => !!(each.flags & TypeFlags.String))) return;
          if (!(this.typeAt(argument).flags & TypeFlags.StringLike)) return;
          keys.push(this.literalKey(this.skipOuter(argument)));
        });
      }
      if (keys.length) out.push({ at: member, keys });
    };
    const calledOn = (access: Ast.Node | undefined, object: Ast.Node): void => {
      if (access?.kind !== k.PropertyAccessExpression || !same((access as Ast.PropertyAccessExpression).expression, object)) return;
      const member = access.parent;
      if (member?.kind === k.CallExpression && same((member as Ast.CallExpression).expression, access)) asks(member as Ast.CallExpression, this.typeAt(access));
    };
    const usesOf = (binding: Ast.Node, use: (reference: Ast.Node) => void): void => {
      const symbol = this.checker.getSymbolAtLocation(binding);
      if (!symbol) return;
      for (const handle of this.referencesTo(symbol)) {
        const reference = handle.resolve();
        if (reference && !same(reference, binding)) use(reference);
      }
    };
    let outer: Ast.Node = call;
    while (outer.parent && (outer.parent.kind === k.ParenthesizedExpression || outer.parent.kind === k.NonNullExpression)) outer = outer.parent;
    const parent = outer.parent;
    calledOn(parent, outer);
    if (parent?.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).initializer && same((parent as Ast.VariableDeclaration).initializer!, outer)) {
      const name = (parent as Ast.VariableDeclaration).name;
      if (name.kind === k.Identifier) usesOf(name, (reference) => calledOn(reference.parent, reference));
      else if (name.kind === k.ObjectBindingPattern) {
        for (const element of (name as Ast.ObjectBindingPattern).elements) {
          const binding = element.name;
          if (binding?.kind !== k.Identifier) continue;
          usesOf(binding, (reference) => {
            const member = reference.parent;
            if (member?.kind === k.CallExpression && same((member as Ast.CallExpression).expression, reference)) asks(member as Ast.CallExpression, this.typeAt(reference));
          });
        }
      }
    }
    return out;
  }
}
