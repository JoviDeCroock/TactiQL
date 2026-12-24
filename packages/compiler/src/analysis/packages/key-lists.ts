/**
 * Keys given to a package as strings or lists of them, and data a call of one takes whole.
 */
import type { Input } from '../analysis-types.ts';
import { HOOKS_THAT_DO_NOT_THROW } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { same } from '../../shared/node-keys.ts';
import { tactiqlPackageOf } from '../../shared/own-packages.ts';
import { RowTypes } from './row-types.ts';

export abstract class KeyLists extends RowTypes {
  /** Whether a declaration is of a test's assertion package (`ASSERTION_PACKAGES`), by its package or `declare module` (in `PassedThrough`). */
  protected abstract assertionPackage(declared: Ast.Node): boolean;
  /** For `checkWholeReads`: whether a library call's declaration derives its result from every key of the argument at `index`, by its shape (`keys`, `values`, `toPairs`, `entries`, `mapValues`): the argument fills a type parameter `T` that no other parameter names, and only functions are handed beside it (a key, a path or a list of keys binds which are read: `pick(todo, ['text'])`, `get(todo, 'a.b')`); a function handed beside it is called with each key or value (`forOwn`, `findKey`), or the declared result is built from `T` (`Array<keyof T>`, `ValueOfUnion<T>[]`, a type mapped over `keyof T`) but is not `T` or a list of it; and the result the call gets holds none of the argument's own types (`clone(todo)`, `merge(todo, extra)`, `groupBy`'s record of rows are copies, followed where they are read; a function returned is called later) (in `WholeReads`). */
  protected abstract enumeratesArgument(call: Ast.CallExpression, index: number): boolean;

  /**
   * For `libraryKeys`: whether a call of code out of sight that is given schema data at a place of its own type parameter
   * consumes it there, so whatever it reads of it is not seen: its result does not give the data back (`string`,
   * `WorkSheet`, an object written out whose members hold only functions and objects of their own, as react-hook-form's
   * `UseFormReturn`), where a container that holds it (`[S, Dispatch]` of `useState`, `Promise<T>`, `Map<K, V>`, `Fuse<T>`,
   * `Readonly<T>`, `{ data: T }`) is read where its contents are. Not the language's own functions, React's hooks, a
   * function that lists every key (TACTIQL1351's), a type parameter constrained to fields of the data, nor a
   * call that is given an item beside the rows at a place of the same parameter (`includes(todos, todo)`, `indexOf`),
   * which compares them.
   */
  protected consumedWhole(call: Ast.CallExpression, declared: Sync.Signature, own: readonly number[], tied: ReadonlySet<number>, input: Input,
    typenames: readonly string[]): boolean {
    const k = this.kind;
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    const path = declaration?.path;
    if (!path || path === this.host.generatedPath || /[\\/]lib\.[\w.]+\.d\.ts$/.test(path) || !!tactiqlPackageOf(path)) return false;
    // A test's assertion (`expect(todo)`, `assert.deepStrictEqual(value, todo)`): it compares what it is given, and a
    // field missing there fails the test (see `ASSERTION_PACKAGES`).
    const declaredAt = declaration?.resolve();
    if (declaredAt && this.assertionPackage(declaredAt)) return false;
    const callee = this.skipOuter(call.expression);
    if (this.libraryHook(call) || (callee.kind === k.Identifier && HOOKS_THAT_DO_NOT_THROW.has((callee as Ast.Identifier).text))) return false;
    // (A function that lists every key of it, `keys(todo)`, is TACTIQL1351's: see `checkWholeReads`.)
    if (input.name === undefined && this.enumeratesArgument(call, input.index)) return false;
    const { TypeFlags } = this.host.backend.sync;
    const mentions = (type: Sync.Type) => [...tied].some((parameter) => this.typeMentions(type, parameter, 0));
    // A function, or an object of functions (rxjs's `Partial<Observer<T>>`), that is called with the data.
    const calledWith = (type: Sync.Type, depth: number): boolean => depth <= 2 && this.unionMembers([this.withoutNullish(type)]).some((member) => {
      const signatures = this.facts.callSignaturesOf(member);
      if (signatures.length) return signatures.some((each) => each.parameters.some((_, at) => mentions(this.facts.parameterType(each, at))));
      return !!(member.flags & TypeFlags.Object) && !this.facts.isList(member) &&
        this.checker.getPropertiesOfType(member).some((property) => calledWith(this.checker.getTypeOfSymbol(property), depth + 1));
    });
    const opening = new Set<number>();
    const carries = (type: Sync.Type | undefined, opened: boolean, depth: number): boolean => {
      if (!type || depth > 5) return false;
      if (tied.has(type.id)) return true;
      const next = (each: Sync.Type | undefined) => carries(each, opened, depth + 1);
      if (type.flags & TypeFlags.UnionOrIntersection) return (type as Sync.UnionOrIntersectionType).getTypes().some(next);
      if (type.flags & TypeFlags.Substitution) return next((type as Sync.SubstitutionType).getBaseType());
      if (type.isIndexedAccessType()) return next(type.getObjectType());
      if (type.isConditionalType()) return [type.getCheckType(), type.getTrueType(), type.getFalseType()].some(next);
      if (type.isMappedType()) return next(type.getConstraintType()) || next(type.getTemplateType());
      if (type.isTypeReference()) {
        if (!this.checker.getTypeArguments(type).some(next)) return false;
        // The language's own containers (`Promise<T>`, `Map<K, V>`, a list, a tuple) hold what they are made of. A class
        // or interface of a package (`Fuse<T>`, `Exporter<T>`) gives the data back only through its members: one that
        // holds it, a method that returns it or calls back with it, an index signature of it. One that only takes it and
        // gives back strings (`new Exporter(todos).toCsv()`) consumed it where it may read any field.
        const declarations = type.getSymbol()?.declarations ?? [];
        if (this.facts.isList(type) || this.checker.isTupleType(type) || !declarations.length ||
          declarations.every((declaration) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(declaration.path))) return true;
        if (opening.has(type.id)) return false;
        opening.add(type.id);
        // What it holds is what a generic of the project is taken to hold (`TypeFacts.heldTypes`): its members' types, its
        // methods' results, its index signatures. Beside that, a method that calls back with the data gives it back there.
        if (this.facts.heldTypes(type).some((held) => carries(held, false, depth + 1))) return true;
        return this.facts.typesOfSymbols(this.facts.recordMembers(type)[0]).some((member) => !!member &&
          this.facts.callSignaturesOf(this.withoutNullish(member)).some((each) => each.parameters.some((_, at) => calledWith(this.facts.parameterType(each, at), 0))));
      }
      // An object written out (`{ data: T; refetch(): void }`): a member that holds the data, not a function, nor what the
      // objects in it hold (react-hook-form's `control._options.values`).
      if (opened || !(type.flags & TypeFlags.Object)) return false;
      return this.checker.getPropertiesOfType(type).some((property) => {
        const member = this.checker.getTypeOfSymbol(property);
        return !this.facts.callSignaturesOf(this.withoutNullish(member)).length && carries(member, true, depth + 1);
      });
    };
    if (carries(this.checker.getReturnTypeOfSignature(declared), false, 0)) return false;
    // A type parameter constrained to fields of the data (`<T extends { done: boolean }>(todos: T[])`): those are what it
    // reads, selected where the constraint is taken; with an index signature beside them (`{ done: boolean; [key: string]:
    // unknown }`) it may read any other field too.
    const at = input.name === undefined ? [this.facts.parameterType(declared, input.index)] : this.genericMember([this.facts.parameterType(declared, input.index)], input.name);
    const parameters: Sync.TypeParameter[] = [];
    const find = (type: Sync.Type, depth: number): void => {
      if (depth > 4) return;
      if (type.isTypeParameter()) {
        if (own.includes(type.id)) parameters.push(type);
        return;
      }
      for (const member of this.unionMembers([type])) {
        if (member !== type) find(member, depth + 1);
        else for (const item of this.listItemTypes(member)) find(item, depth + 1);
      }
    };
    for (const type of at) find(type, 0);
    // (A union of them, `{ done: boolean } | { text: string }`, names what each member names, beside a member no row can be:
    // `undefined`, a function. See `libraryConstrained`'s fixture.)
    const namesFields = (constraint: Sync.Type | undefined): boolean => {
      if (!constraint) return false;
      const members = this.unionMembers([this.withoutNullish(constraint)]).filter((member) => !this.facts.callSignaturesOf(member).length);
      return members.some((member) => this.checker.getPropertiesOfType(member).some((property) => typenames.some((typename) => !!this.schema.field(typename, property.name)))) &&
        members.every((member) => !this.checker.getIndexInfosOfType(member).length);
    };
    if (parameters.some((parameter) => namesFields(parameter.getConstraint()))) return false;
    // A function handed beside the data at a place that takes it (`R.pipe(todos, R.map(...))`): the data goes to it, which
    // is followed, or said where it is not (TACTIQL1055).
    const hands = (call.arguments ?? []).some((argument, index) => index !== input.index && argument.kind !== k.SpreadElement &&
      this.unionMembers([this.facts.parameterType(declared, index)]).some((member) => this.facts.callSignaturesOf(member).some((each) =>
        each.parameters.some((_, at) => [...tied].some((parameter) => this.typeMentions(this.facts.parameterType(each, at), parameter, 0))))));
    if (hands) return false;
    // The same in the object the data is given in, at a member the call gives (`useReactTable({ data, columns })`, whose
    // columns take a row in `accessorFn`), in a list or an object there. Not a member it leaves out (react-hook-form's
    // `resolver`), nor a handler (`onRow`), which do not read the data for what the call makes of it.
    const argument = call.arguments?.[input.index];
    if (input.name !== undefined && argument && argument.kind !== k.SpreadElement) {
      const takesData = (type: Sync.Type, depth: number): boolean => depth <= 3 && this.unionMembers([type]).some((member) => {
        const signatures = this.facts.callSignaturesOf(member);
        if (signatures.length) return !this.handlerType([member]) && signatures.some((each) =>
          each.parameters.some((_, at) => [...tied].some((parameter) => this.typeMentions(this.facts.parameterType(each, at), parameter, 0))));
        const items = this.listItemTypes(member);
        if (items.length) return items.some((item) => takesData(item, depth + 1));
        return !!(member.flags & TypeFlags.Object) &&
          this.checker.getPropertiesOfType(member).some((property) => takesData(this.withoutNullish(this.checker.getTypeOfSymbol(property)), depth + 1));
      });
      const given = this.checker.getPropertiesOfType(this.withoutNullish(this.typeAt(argument))).map((property) => property.name).filter((name) => name !== input.name);
      const parameter = this.facts.parameterType(declared, input.index);
      if (given.some((name) => this.genericMember([parameter], name).some((member) => takesData(this.withoutNullish(member), 0)))) return false;
    }
    // A method of what holds the same data (`expect(todo).toBe(todo)`, `_(todos).includes(todo)`): it compares them.
    if (callee.kind === k.PropertyAccessExpression &&
      this.heldTypenames(this.withoutNullish(this.typeAt((callee as Ast.PropertyAccessExpression).expression))).some((typename) => typenames.includes(typename))) return false;
    if (input.name !== undefined) return true;
    // An item of the rows beside them at a place of the same type parameter: the call compares them.
    return !(call.arguments ?? []).some((argument, index) => index !== input.index && argument.kind !== k.SpreadElement &&
      own.some((parameter) => this.typeMentions(this.facts.parameterType(declared, index), parameter, 0)) &&
      this.carriedAt(argument).some((typename) => typenames.includes(typename)));
  }

  /**
   * For `libraryKeys`: a member type a library reads a field by, typed as any string (MUI's `field: string`, react-data-grid's
   * `key: string`, React's `Key`, `PropertyKey`): some string, and nothing but strings, numbers and null or undefined.
   */
  protected plainKeyType(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => member.flags & TypeFlags.String) && members.every((member) =>
      member.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void));
  }

  /**
   * For `libraryKeys`' `recordKeys`: a map of names to strings, under any name (`{ [key: string]: string }`, chart.js's
   * `parsing`), beside `false` or nothing: no named member, and each index signature's value a plain string.
   */
  protected keyRecord(types: readonly Sync.Type[]): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = this.unionMembers(types.map((type) => this.withoutNullish(type))).filter((member) =>
      !(member.flags & (TypeFlags.BooleanLiteral | TypeFlags.Boolean | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
    return members.length > 0 && members.every((member) => {
      if (!(member.flags & TypeFlags.Object) || this.facts.callSignaturesOf(member).length) return false;
      const [properties, indexes] = this.facts.recordMembers(member);
      return !properties.length && indexes.length > 0 && indexes.every((info) => this.plainKeyType(info.valueType));
    });
  }

  /** For `libraryKeys`: a list of such strings (minisearch's `fields: string[]`, `readonly string[]`). */
  protected plainKeyList(type: Sync.Type): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    const list = this.withoutNullish(type);
    // (Told by the type's flags first: the checker's array test is a round trip, and a library's column type has dozens of
    // members typed as functions and objects of their own, which no array is.)
    if (!(list.flags & TypeFlags.Object) || !((list as Sync.ObjectType).objectFlags & ObjectFlags.Reference)) return false;
    const element = this.facts.isArray(list) ? this.facts.typeArguments(list)[0] : undefined;
    return !!element && this.plainKeyType(element);
  }

  /**
   * For `libraryKeys`: whether a function's declared type is a handler's, called for what it does and not for a value
   * (Formik's `onSubmit: (values, helpers) => void | Promise<any>`, `onChange`): every call signature returns `void`,
   * `undefined`, or a promise of nothing in particular. What such a function reads of the data is not how the library
   * reads it to show it. False where no type says (a function the library types `any`).
   */
  protected handlerType(types: readonly Sync.Type[]): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const signatures = this.unionMembers(types).flatMap((member) => this.facts.callSignaturesOf(member));
    if (!signatures.length) return false;
    const nothing = (type: Sync.Type) => !!(type.flags & (TypeFlags.Void | TypeFlags.Undefined | TypeFlags.Never));
    return signatures.every((signature) => this.unionMembers([this.checker.getReturnTypeOfSignature(signature)]).every((member) => {
      if (nothing(member)) return true;
      const name = member.getSymbol()?.name;
      if (!member.isTypeReference() || (name !== 'Promise' && name !== 'PromiseLike')) return false;
      return this.checker.getTypeArguments(member).every((argument) => nothing(argument) || !!(argument.flags & (TypeFlags.Any | TypeFlags.Unknown)));
    }));
  }

  /**
   * For `libraryKeys`: a member type a library reads a field or a path of fields by, written as a list or as one name (a Fuse
   * key's `name: string | string[]`), or a list alone (papaparse's `fields: string[]`, see `plainKeyList`).
   */
  protected keyOrKeyList(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = this.unionMembers([type]);
    return members.some((member) => this.plainKeyList(member)) && members.every((member) => this.plainKeyList(member) ||
      !!(member.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
  }

  /** Whether names make a path of fields from the data's types (`['author', 'name']`): each a field, each before the last of an object type. */
  protected fieldPath(typenames: readonly string[], parts: readonly string[]): boolean {
    let types = typenames;
    for (const [index, part] of parts.entries()) {
      const field = types.map((type) => this.schema.field(type, part)).find((each) => !!each);
      if (!field) return false;
      if (index === parts.length - 1) return true;
      const named = this.schema.compositeFieldType(field);
      if (!named) return false;
      types = this.schema.possibleTypes(named);
    }
    return false;
  }
}
