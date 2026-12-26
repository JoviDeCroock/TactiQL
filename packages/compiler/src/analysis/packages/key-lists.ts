/**
 * Keys given to a package as strings or lists of them, and data a call of one takes whole.
 */
import type { Input } from '../analysis-types.ts';
import { HOOKS_THAT_DO_NOT_THROW } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { tactiqlPackageOf } from '../../shared/own-packages.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { signatureOf, typeAt } from '../checker-access.ts';
import { assertionPackage } from '../callbacks/passed-through.ts';
import { skipOuter } from '../syntax-helpers.ts';
import { libraryHook } from '../hoisting/quiet-code.ts';
import { enumeratesArgument } from '../callbacks/whole-reads.ts';
import { genericMember, listItemTypes, typeMentions, unionMembers } from './row-types.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { heldTypenames } from '../resolution/loose-values.ts';
import { carriedAt } from '../owners/parameter-types.ts';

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
export function consumedWhole(mod: ModuleAnalysis, call: Ast.CallExpression, declared: Sync.Signature, own: readonly number[], tied: ReadonlySet<number>, input: Input,
  typenames: readonly string[]): boolean {
  const k = mod.kind;
  const signature = signatureOf(mod, call);
  const declaration = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
  const path = declaration?.path;
  if (!path || path === mod.host.generatedPath || /[\\/]lib\.[\w.]+\.d\.ts$/.test(path) || !!tactiqlPackageOf(path)) return false;
  // A test's assertion (`expect(todo)`, `assert.deepStrictEqual(value, todo)`): it compares what it is given, and a
  // field missing there fails the test (see `ASSERTION_PACKAGES`).
  const declaredAt = declaration?.resolve();
  if (declaredAt && assertionPackage(mod, declaredAt)) return false;
  const callee = skipOuter(mod, call.expression);
  if (libraryHook(mod, call) || (callee.kind === k.Identifier && HOOKS_THAT_DO_NOT_THROW.has((callee as Ast.Identifier).text))) return false;
  // (A function that lists every key of it, `keys(todo)`, is TACTIQL1351's: see `checkWholeReads`.)
  if (input.name === undefined && enumeratesArgument(mod, call, input.index)) return false;
  const { TypeFlags } = mod.host.backend.sync;
  const mentions = (type: Sync.Type) => [...tied].some((parameter) => typeMentions(mod, type, parameter, 0));
  // A function, or an object of functions (rxjs's `Partial<Observer<T>>`), that is called with the data.
  const calledWith = (type: Sync.Type, depth: number): boolean => depth <= 2 && unionMembers(mod, [withoutNullish(mod, type)]).some((member) => {
    const signatures = mod.facts.callSignaturesOf(member);
    if (signatures.length) return signatures.some((each) => each.parameters.some((_, at) => mentions(mod.facts.parameterType(each, at))));
    return !!(member.flags & TypeFlags.Object) && !mod.facts.isList(member) &&
      mod.checker.getPropertiesOfType(member).some((property) => calledWith(mod.checker.getTypeOfSymbol(property), depth + 1));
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
      if (!mod.checker.getTypeArguments(type).some(next)) return false;
      // The language's own containers (`Promise<T>`, `Map<K, V>`, a list, a tuple) hold what they are made of. A class
      // or interface of a package (`Fuse<T>`, `Exporter<T>`) gives the data back only through its members: one that
      // holds it, a method that returns it or calls back with it, an index signature of it. One that only takes it and
      // gives back strings (`new Exporter(todos).toCsv()`) consumed it where it may read any field.
      const declarations = type.getSymbol()?.declarations ?? [];
      if (mod.facts.isList(type) || mod.checker.isTupleType(type) || !declarations.length ||
        declarations.every((declaration) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(declaration.path))) return true;
      if (opening.has(type.id)) return false;
      opening.add(type.id);
      // What it holds is what a generic of the project is taken to hold (`TypeFacts.heldTypes`): its members' types, its
      // methods' results, its index signatures. Beside that, a method that calls back with the data gives it back there.
      if (mod.facts.heldTypes(type).some((held) => carries(held, false, depth + 1))) return true;
      return mod.facts.typesOfSymbols(mod.facts.recordMembers(type)[0]).some((member) => !!member &&
        mod.facts.callSignaturesOf(withoutNullish(mod, member)).some((each) => each.parameters.some((_, at) => calledWith(mod.facts.parameterType(each, at), 0))));
    }
    // An object written out (`{ data: T; refetch(): void }`): a member that holds the data, not a function, nor what the
    // objects in it hold (react-hook-form's `control._options.values`).
    if (opened || !(type.flags & TypeFlags.Object)) return false;
    return mod.checker.getPropertiesOfType(type).some((property) => {
      const member = mod.checker.getTypeOfSymbol(property);
      return !mod.facts.callSignaturesOf(withoutNullish(mod, member)).length && carries(member, true, depth + 1);
    });
  };
  if (carries(mod.checker.getReturnTypeOfSignature(declared), false, 0)) return false;
  // A type parameter constrained to fields of the data (`<T extends { done: boolean }>(todos: T[])`): those are what it
  // reads, selected where the constraint is taken; with an index signature beside them (`{ done: boolean; [key: string]:
  // unknown }`) it may read any other field too.
  const at = input.name === undefined ? [mod.facts.parameterType(declared, input.index)] : genericMember(mod, [mod.facts.parameterType(declared, input.index)], input.name);
  const parameters: Sync.TypeParameter[] = [];
  const find = (type: Sync.Type, depth: number): void => {
    if (depth > 4) return;
    if (type.isTypeParameter()) {
      if (own.includes(type.id)) parameters.push(type);
      return;
    }
    for (const member of unionMembers(mod, [type])) {
      if (member !== type) find(member, depth + 1);
      else for (const item of listItemTypes(mod, member)) find(item, depth + 1);
    }
  };
  for (const type of at) find(type, 0);
  // (A union of them, `{ done: boolean } | { text: string }`, names what each member names, beside a member no row can be:
  // `undefined`, a function. See `libraryConstrained`'s fixture.)
  const namesFields = (constraint: Sync.Type | undefined): boolean => {
    if (!constraint) return false;
    const members = unionMembers(mod, [withoutNullish(mod, constraint)]).filter((member) => !mod.facts.callSignaturesOf(member).length);
    return members.some((member) => mod.checker.getPropertiesOfType(member).some((property) => typenames.some((typename) => !!mod.schema.field(typename, property.name)))) &&
      members.every((member) => !mod.checker.getIndexInfosOfType(member).length);
  };
  if (parameters.some((parameter) => namesFields(parameter.getConstraint()))) return false;
  // A function handed beside the data at a place that takes it (`R.pipe(todos, R.map(...))`): the data goes to it, which
  // is followed, or said where it is not (TACTIQL1055).
  const hands = (call.arguments ?? []).some((argument, index) => index !== input.index && argument.kind !== k.SpreadElement &&
    unionMembers(mod, [mod.facts.parameterType(declared, index)]).some((member) => mod.facts.callSignaturesOf(member).some((each) =>
      each.parameters.some((_, at) => [...tied].some((parameter) => typeMentions(mod, mod.facts.parameterType(each, at), parameter, 0))))));
  if (hands) return false;
  // The same in the object the data is given in, at a member the call gives (`useReactTable({ data, columns })`, whose
  // columns take a row in `accessorFn`), in a list or an object there. Not a member it leaves out (react-hook-form's
  // `resolver`), nor a handler (`onRow`), which do not read the data for what the call makes of it.
  const argument = call.arguments?.[input.index];
  if (input.name !== undefined && argument && argument.kind !== k.SpreadElement) {
    const takesData = (type: Sync.Type, depth: number): boolean => depth <= 3 && unionMembers(mod, [type]).some((member) => {
      const signatures = mod.facts.callSignaturesOf(member);
      if (signatures.length) return !handlerType(mod, [member]) && signatures.some((each) =>
        each.parameters.some((_, at) => [...tied].some((parameter) => typeMentions(mod, mod.facts.parameterType(each, at), parameter, 0))));
      const items = listItemTypes(mod, member);
      if (items.length) return items.some((item) => takesData(item, depth + 1));
      return !!(member.flags & TypeFlags.Object) &&
        mod.checker.getPropertiesOfType(member).some((property) => takesData(withoutNullish(mod, mod.checker.getTypeOfSymbol(property)), depth + 1));
    });
    const given = mod.checker.getPropertiesOfType(withoutNullish(mod, typeAt(mod, argument))).map((property) => property.name).filter((name) => name !== input.name);
    const parameter = mod.facts.parameterType(declared, input.index);
    if (given.some((name) => genericMember(mod, [parameter], name).some((member) => takesData(withoutNullish(mod, member), 0)))) return false;
  }
  // A method of what holds the same data (`expect(todo).toBe(todo)`, `_(todos).includes(todo)`): it compares them.
  if (callee.kind === k.PropertyAccessExpression &&
    heldTypenames(mod, withoutNullish(mod, typeAt(mod, (callee as Ast.PropertyAccessExpression).expression))).some((typename) => typenames.includes(typename))) return false;
  if (input.name !== undefined) return true;
  // An item of the rows beside them at a place of the same type parameter: the call compares them.
  return !(call.arguments ?? []).some((argument, index) => index !== input.index && argument.kind !== k.SpreadElement &&
    own.some((parameter) => typeMentions(mod, mod.facts.parameterType(declared, index), parameter, 0)) &&
    carriedAt(mod, argument).some((typename) => typenames.includes(typename)));
}

/**
 * For `libraryKeys`: a member type a library reads a field by, typed as any string (MUI's `field: string`, react-data-grid's
 * `key: string`, React's `Key`, `PropertyKey`): some string, and nothing but strings, numbers and null or undefined.
 */
export function plainKeyType(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  return members.some((member) => member.flags & TypeFlags.String) && members.every((member) =>
    member.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void));
}

/**
 * For `libraryKeys`' `recordKeys`: a map of names to strings, under any name (`{ [key: string]: string }`, chart.js's
 * `parsing`), beside `false` or nothing: no named member, and each index signature's value a plain string.
 */
export function keyRecord(mod: ModuleAnalysis, types: readonly Sync.Type[]): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const members = unionMembers(mod, types.map((type) => withoutNullish(mod, type))).filter((member) =>
    !(member.flags & (TypeFlags.BooleanLiteral | TypeFlags.Boolean | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
  return members.length > 0 && members.every((member) => {
    if (!(member.flags & TypeFlags.Object) || mod.facts.callSignaturesOf(member).length) return false;
    const [properties, indexes] = mod.facts.recordMembers(member);
    return !properties.length && indexes.length > 0 && indexes.every((info) => plainKeyType(mod, info.valueType));
  });
}

/** For `libraryKeys`: a list of such strings (minisearch's `fields: string[]`, `readonly string[]`). */
export function plainKeyList(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags, ObjectFlags } = mod.host.backend.sync;
  const list = withoutNullish(mod, type);
  // (Told by the type's flags first: the checker's array test is a round trip, and a library's column type has dozens of
  // members typed as functions and objects of their own, which no array is.)
  if (!(list.flags & TypeFlags.Object) || !((list as Sync.ObjectType).objectFlags & ObjectFlags.Reference)) return false;
  const element = mod.facts.isArray(list) ? mod.facts.typeArguments(list)[0] : undefined;
  return !!element && plainKeyType(mod, element);
}

/**
 * For `libraryKeys`: whether a function's declared type is a handler's, called for what it does and not for a value
 * (Formik's `onSubmit: (values, helpers) => void | Promise<any>`, `onChange`): every call signature returns `void`,
 * `undefined`, or a promise of nothing in particular. What such a function reads of the data is not how the library
 * reads it to show it. False where no type says (a function the library types `any`).
 */
export function handlerType(mod: ModuleAnalysis, types: readonly Sync.Type[]): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const signatures = unionMembers(mod, types).flatMap((member) => mod.facts.callSignaturesOf(member));
  if (!signatures.length) return false;
  const nothing = (type: Sync.Type) => !!(type.flags & (TypeFlags.Void | TypeFlags.Undefined | TypeFlags.Never));
  return signatures.every((signature) => unionMembers(mod, [mod.checker.getReturnTypeOfSignature(signature)]).every((member) => {
    if (nothing(member)) return true;
    const name = member.getSymbol()?.name;
    if (!member.isTypeReference() || (name !== 'Promise' && name !== 'PromiseLike')) return false;
    return mod.checker.getTypeArguments(member).every((argument) => nothing(argument) || !!(argument.flags & (TypeFlags.Any | TypeFlags.Unknown)));
  }));
}

/**
 * For `libraryKeys`: a member type a library reads a field or a path of fields by, written as a list or as one name (a Fuse
 * key's `name: string | string[]`), or a list alone (papaparse's `fields: string[]`, see `plainKeyList`).
 */
export function keyOrKeyList(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const members = unionMembers(mod, [type]);
  return members.some((member) => plainKeyList(mod, member)) && members.every((member) => plainKeyList(mod, member) ||
    !!(member.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
}

/** Whether names make a path of fields from the data's types (`['author', 'name']`): each a field, each before the last of an object type. */
export function fieldPath(mod: ModuleAnalysis, typenames: readonly string[], parts: readonly string[]): boolean {
  let types = typenames;
  for (const [index, part] of parts.entries()) {
    const field = types.map((type) => mod.schema.field(type, part)).find((each) => !!each);
    if (!field) return false;
    if (index === parts.length - 1) return true;
    const named = mod.schema.compositeFieldType(field);
    if (!named) return false;
    types = mod.schema.possibleTypes(named);
  }
  return false;
}

