/**
 * What the analysis asks of types, kept by type: property names and their types, signatures,
 * constraints, the generated module's branded types.
 */
import type { Ast, Backend, Sync } from './backend.ts';
import { isExternalPath } from '../analysis/builtins.ts';
import { API, MUTATION_EXECUTOR, PAGES_DEFINITION, PREVIOUS_PAGES_DEFINITION, SESSION_API, QUERY_DEFINITION, SUBSCRIPTION_EXECUTOR, SUBSCRIPTION_STREAM } from '../schema/codegen.ts';
import type { SchemaModel } from '../schema/schema.ts';
import { tactiqlPackageOf } from '../shared/own-packages.ts';
import { ReadingCache, readText } from './text-reads.ts';

export type ExecutorKind = 'mutation' | 'subscription';

const NONE: readonly string[] = Object.freeze([]);

/**
 * Property names, as the compiler compares what a read depends on with what a write
 * changes: names, `index` for any element of a list, `any` for any name at all.
 */
export interface PropertyNames {
  readonly names: ReadonlySet<string>;
  readonly index?: boolean;
  readonly any?: boolean;
}

/** What one type holds directly: its property names, and the types of what they hold. */
interface OwnNames {
  readonly names: readonly string[];
  readonly index: boolean;
  readonly any: boolean;
  readonly children: readonly Sync.Type[];
}

/** Types visited for one answer before the compiler gives up and says any name. */
const MAX_NAMED_TYPES = 2000;

/** A walk that asks the checker as it goes, for `api.batch` to run beside others. */
// oxlint-disable-next-line no-explicit-any -- each request it makes is answered with a type of its own
type Asking = Generator<Request, void, any>;
type Request = ReturnType<Sync.Checker['isArrayType']['gen']> extends Generator<infer R> ? R | YieldOf<ReturnType<typeof Sync.all>> : never;
type YieldOf<G> = G extends Generator<infer R> ? R : never;

/**
 * Maps TypeScript types back to the GraphQL object types they stand for. Everything is
 * memoized by type id, since each question is a round trip to the checker process.
 */
export class TypeFacts {
  private readonly backend: Backend;
  private readonly api: Sync.API;
  private readonly checker: Sync.Checker;
  private readonly schema: SchemaModel;
  /** Canonical path key of the generated schema module. */
  private readonly generatedPath: string;
  private declaredSignatures = new WeakMap<Ast.Node, Sync.Signature>();
  private propertyTypes = new Map<string, Sync.Type | undefined>();
  private propertySymbols = new Map<string, Sync.Symbol | undefined>();
  private nonNullables = new Map<number | string, Sync.Type>();
  private callSignatures = new Map<number, readonly Sync.Signature[]>();
  /** The signatures of the functions in a value of a type, by its id (see functions-in-types.ts). */
  readonly signaturesIn = new Map<number, readonly Sync.Signature[]>();
  private constraints = new Map<number, Sync.Type>();
  private argumentsByType = new Map<number, readonly Sync.Type[]>();
  private childrenByType = new Map<number, readonly Sync.Type[]>();
  private objectNames = new Map<number, string | null>();
  private directNames = new Map<number, readonly string[]>();
  private carriedNames = new Map<number, readonly string[]>();
  /** Whether schema data can be found below a type (see `dataReach`). */
  readonly dataReaches = new Map<number, 'nothing' | 'unknown' | 'data'>();
  /** Whether all a type hides it hides in members of names of their own (see `hidesInMembers`), by type. */
  readonly hiddenInMembers = new Map<number, boolean>();
  /**
   * Answers of the analysis about a type alone, kept here for every module that asks, each of which owes the files read for
   * them: `heldTypenames`, whether one of the members it looked at is typed unknown, `typeHolds` and `projectedSlots`.
   */
  readonly held = new ReadingCache<number, readonly string[]>();
  readonly withUnknown = new Set<number>();
  readonly holding = new ReadingCache<number, boolean>();
  readonly projected = new ReadingCache<number, readonly { path: readonly string[]; carried: readonly string[] }[]>();
  /**
   * The answers about nodes of a file other than the one asking (`typeAt`, `signatureOf`, `symbolAt`), by node: the
   * parameters of a component are asked about by every module that renders it.
   */
  readonly typesElsewhere = new Map<string, Sync.Type>();
  readonly signaturesElsewhere = new Map<string, Sync.Signature>();
  readonly symbolsElsewhere = new Map<string, Sync.Symbol | null>();
  /** Types no data can be found below, which may still say nothing of what they hold. */
  readonly dataless = new Set<number>();
  private heldIn = new Map<number, readonly Sync.Type[]>();
  private executorKinds = new Map<number, ExecutorKind | null>();
  private arrays = new Map<number, boolean>();
  private symbolTypes = new WeakMap<Sync.Symbol, Sync.Type>();
  /** The references to a symbol in a file, by file and symbol id: of this snapshot only, as its handles are. */
  private referencesByFile = new Map<string, Map<number, readonly Sync.NodeHandle[]>>();
  private parameterTypes = new Map<number, Map<number, Sync.Type>>();
  private aliases = new WeakMap<Sync.Symbol, Sync.Symbol>();
  private assignables = new Map<string, boolean>();
  private ownNames = new Map<number, OwnNames>();
  private deepNamesOf = new Map<number, PropertyNames>();
  private definitions = new Map<number, boolean>();
  private apis = new Map<number, boolean>();

  constructor(backend: Backend, api: Sync.API, checker: Sync.Checker, schema: SchemaModel, generatedPath: string) {
    this.backend = backend;
    this.checker = checker;
    this.api = api;
    this.schema = schema;
    this.generatedPath = generatedPath;
  }

  /** The checker's array test is remote. Its tuple test reads a flag on the type. (No array is anything but an object.) */
  isArray(type: Sync.Type): boolean {
    let array = this.arrays.get(type.id);
    if (array === undefined) {
      array = !!(type.flags & this.backend.sync.TypeFlags.Object) && this.checker.isArrayType(type);
      this.arrays.set(type.id, array);
    }
    return array;
  }

  /**
   * Whether a type is an array or tuple type, also intersected with a function (a list
   * field whose arguments are optional, `$Field<readonly Comment[], ...>`).
   */
  isList(type: Sync.Type): boolean {
    return type.flags & this.backend.sync.TypeFlags.Intersection
      ? (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.isList(member))
      : this.isArray(type) || this.checker.isTupleType(type);
  }

  /** A declaration has one signature in this snapshot. Instantiations still belong to individual calls. */
  declaredSignature(node: Ast.Node): Sync.Signature {
    let signature = this.declaredSignatures.get(node);
    if (!signature) {
      signature = this.checker.getSignatureFromDeclaration(node);
      this.declaredSignatures.set(node, signature);
    }
    return signature;
  }

  /** Ask about the instantiated receiver, including lookups that find no such property. */
  propertyType(type: Sync.Type, name: string): Sync.Type | undefined {
    const key = `${type.id}:${name}`;
    if (!this.propertyTypes.has(key)) this.propertyTypes.set(key, this.checker.getTypeOfPropertyOfType(type, name));
    return this.propertyTypes.get(key);
  }

  /** The analysis will read the same names on the value and on the parameter
   * it goes to. Cache even a missing member, as propertyType does. */
  prefetchPropertyTypes(properties: readonly Sync.Symbol[], given?: Sync.Type, expected?: Sync.Type): void {
    if (properties.length < 2) return;
    const missing: { key: string; type: Sync.Type; name: string }[] = [];
    for (const type of given?.id === expected?.id ? [given] : [given, expected]) {
      if (!type) continue;
      for (const { name } of properties) {
        const key = `${type.id}:${name}`;
        if (!this.propertyTypes.has(key)) missing.push({ key, type, name });
      }
    }
    if (missing.length < 2) return;
    const types = this.api.batch(...missing.map(({ type, name }) => this.checker.getTypeOfPropertyOfType.gen(type, name)));
    missing.forEach(({ key }, i) => this.propertyTypes.set(key, types[i]));
  }

  /** Whether a value of one type can be given where the other is expected, asked once per pair: the same component is asked about at every place it is rendered. */
  isAssignable(source: Sync.Type, target: Sync.Type): boolean {
    const key = `${source.id}:${target.id}`;
    let assignable = this.assignables.get(key);
    if (assignable === undefined) this.assignables.set(key, (assignable = this.checker.isTypeAssignableTo(source, target)));
    return assignable;
  }

  /** The type without null and undefined, asked once per type. */
  nonNullable(type: Sync.Type): Sync.Type {
    let found = this.nonNullables.get(type.id);
    if (!found) this.nonNullables.set(type.id, (found = this.checker.getNonNullableType(type)));
    return found;
  }

  /** All the calls of a generic see the same constraint on its declaration. */
  constraintOf(type: Sync.Type): Sync.Type {
    if (!type.isTypeParameter()) return type;
    let base = this.constraints.get(type.id);
    if (!base) this.constraints.set(type.id, (base = this.checker.getBaseConstraintOfType(type) ?? type));
    return base;
  }

  /** The constraints of the type parameters among these, in one round trip (`constraintOf` then answers). */
  prefetchConstraints(types: readonly Sync.Type[]): void {
    const missing = [...new Map(types.filter((type) => type.isTypeParameter() && !this.constraints.has(type.id)).map((type) => [type.id, type])).values()];
    if (missing.length > 1) this.api.batch(...missing.map((type) => this.prefetchConstraint(type)));
  }

  private *prefetchConstraint(type: Sync.Type) {
    if (!this.constraints.has(type.id)) this.constraints.set(type.id, (yield* this.checker.getBaseConstraintOfType.gen(type)) ?? type);
  }

  /** The properties of a type that is no union, known from asking for all of them: `propertySymbol` then answers for each. */
  knowProperties(type: Sync.Type, properties: readonly Sync.Symbol[]): void {
    for (const property of properties) {
      const key = `${type.id}:${property.name}`;
      if (!this.propertySymbols.has(key)) this.propertySymbols.set(key, property);
    }
  }

  /**
   * The property of each type without null and undefined, by name, for many reads at once (the destructured names of a
   * module, see `plainReadsIn`): two round trips, not two per read. `nonNullable` and `propertySymbol` then answer.
   */
  prefetchProperties(reads: readonly { type: Sync.Type; name: string }[]): void {
    try {
      const types = [...new Map(reads.map(({ type }) => [type.id, type])).values()].filter((type) => !this.nonNullables.has(type.id));
      if (types.length > 1) this.api.batch(...types.map((type) => this.prefetchNonNullable(type)));
      const pairs = new Map<string, { type: Sync.Type; name: string }>();
      for (const { type, name } of reads) {
        const present = this.nonNullable(type);
        const key = `${present.id}:${name}`;
        if (!this.propertySymbols.has(key)) pairs.set(key, { type: present, name });
      }
      if (pairs.size > 1) this.api.batch(...[...pairs.values()].map(({ type, name }) => this.prefetchProperty(type, name)));
    } catch {
      // A prefetch only saves round trips: what it did not answer is asked one by one.
    }
  }

  /**
   * Each type without null and undefined (`nonNullable`), those not known yet asked in one round trip. An object type and a
   * primitive are taken as they are: without null and undefined they are themselves, or no object.
   */
  nonNullableEach(types: readonly Sync.Type[]): Sync.Type[] {
    const { TypeFlags } = this.backend.sync;
    const settled = TypeFlags.Object | TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike |
      TypeFlags.ESSymbolLike | TypeFlags.EnumLike | TypeFlags.Void | TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Never |
      TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive;
    const asked = (type: Sync.Type) => !(type.flags & settled) || !!(type.flags & TypeFlags.Union);
    const missing = [...new Map(types.filter((type) => asked(type) && !this.nonNullables.has(type.id)).map((type) => [type.id, type])).values()];
    if (missing.length > 1) this.api.batch(...missing.map((type) => this.prefetchNonNullable(type)));
    return types.map((type) => (asked(type) ? this.nonNullable(type) : type));
  }

  /** The properties of each type (`getPropertiesOfType`), in one round trip. */
  propertiesOfTypes(types: readonly Sync.Type[]): (readonly Sync.Symbol[])[] {
    if (types.length === 1) return [this.checker.getPropertiesOfType(types[0]!)];
    return this.api.batch(...types.map((type) => this.checker.getPropertiesOfType.gen(type)));
  }

  /** The type of the member of a name of each type, in one round trip (`propertyType` then answers). */
  prefetchMember(types: readonly Sync.Type[], name: string): void {
    const missing = types.filter((type) => !this.propertyTypes.has(`${type.id}:${name}`));
    if (missing.length < 2) return;
    const members = this.api.batch(...missing.map((type) => this.checker.getTypeOfPropertyOfType.gen(type, name)));
    missing.forEach((type, index) => this.propertyTypes.set(`${type.id}:${name}`, members[index]));
  }

  /** The type arguments of the references among these, in one round trip (`typeArguments` then answers). */
  prefetchArguments(types: readonly Sync.Type[]): void {
    const missing = types.filter((type) => type.isTypeReference() && !this.argumentsByType.has(type.id));
    if (missing.length < 2) return;
    const all = this.api.batch(...missing.map((type) => this.checker.getTypeArguments.gen(type as Sync.TypeReference)));
    missing.forEach((type, index) => this.argumentsByType.set(type.id, all[index]!));
  }

  private *prefetchNonNullable(type: Sync.Type) {
    this.nonNullables.set(type.id, yield* this.checker.getNonNullableType.gen(type));
  }

  private *prefetchProperty(type: Sync.Type, name: string) {
    this.propertySymbols.set(`${type.id}:${name}`, yield* this.checker.getPropertyOfType.gen(type, name));
  }

  /**
   * bindHeldCallbacks inspects every property of the parameter, including optional
   * callbacks. Let the checker answer one round per step (property, union members,
   * signatures, parameters) across all of them. The analysis still uses the normal
   * lookups, including for constraints and intersections.
   */
  prefetchCallbacks(type: Sync.Type, properties: readonly Sync.Symbol[]): void {
    if (properties.length < 2) return;
    const missing = properties.filter(({ name }) => !this.propertyTypes.has(`${type.id}:${name}`));
    if (missing.length < 2) return;
    try {
      this.api.batch(...missing.map(({ name }) => this.prefetchCallback(type, name)));
    } catch {
      // As with aliases, ask individually for any answers the batch did not supply.
    }
  }

  private *prefetchCallback(type: Sync.Type, name: string) {
    const property = yield* this.checker.getTypeOfPropertyOfType.gen(type, name);
    this.propertyTypes.set(`${type.id}:${name}`, property);
    if (!property) return;
    const { TypeFlags, all } = this.backend.sync;
    const members = property.flags & TypeFlags.Union ? yield* (property as Sync.UnionOrIntersectionType).getTypes.gen() : [property];
    const objects = members.filter((member) => member.flags & TypeFlags.Object);
    if (!objects.length) return;
    const [signatures] = yield* all(
      all(...objects.map((member) => member.getCallSignatures.gen())),
      all(...objects.map((member) => member.getSymbol.gen())),
    );
    const missing = signatures.flat().flatMap((signature) => signature.parameters.flatMap((_, index) =>
      this.parameterTypes.get(signature.id)?.has(index) ? [] : [{ signature, index }]));
    if (!missing.length) return;
    const parameters = yield* all(...missing.map(({ signature, index }) => this.checker.getParameterType.gen(signature, index)));
    missing.forEach(({ signature, index }, i) => this.parametersOf(signature).set(index, parameters[i]!));
  }

  propertySymbol(type: Sync.Type, name: string): Sync.Symbol | undefined {
    const key = `${type.id}:${name}`;
    if (!this.propertySymbols.has(key)) this.propertySymbols.set(key, this.checker.getPropertyOfType(type, name));
    return this.propertySymbols.get(key);
  }

  /**
   * An object passed to a call may be schema data, a callback or a list. The checker
   * API keeps symbols and call signatures on the type. Only isArrayType needs our cache.
   */
  prefetchInputs(inputs: readonly Sync.Type[]): void {
    const { TypeFlags } = this.backend.sync;
    const objects = [...new Set(inputs)].filter((type) => type.flags & TypeFlags.Object);
    // Of an intersection its signatures, and which of its members is a list.
    const mixed = [...new Set(inputs)].filter((type) => type.flags & TypeFlags.Intersection) as Sync.UnionOrIntersectionType[];
    if (!objects.length && !mixed.length) return;
    this.api.batch(
      ...objects.map((type) => type.getSymbol.gen()),
      ...objects.map((type) => type.getCallSignatures.gen()),
      ...objects.filter((type) => !this.arrays.has(type.id)).map((type) => this.prefetchArray(type)),
      ...mixed.map((type) => this.prefetchMixed(type)),
    );
  }

  private *prefetchMixed(type: Sync.UnionOrIntersectionType): Asking {
    const { TypeFlags, SignatureKind, all } = this.backend.sync;
    if (!this.callSignatures.has(type.id)) this.callSignatures.set(type.id, yield* this.checker.getSignaturesOfType.gen(type, SignatureKind.Call));
    const members = (yield* type.getTypes.gen()).filter((member) => member.flags & TypeFlags.Object && !this.arrays.has(member.id));
    if (members.length) yield* all(...members.map((member) => this.prefetchArray(member)));
  }

  private *prefetchArray(type: Sync.Type) {
    this.arrays.set(type.id, yield* this.checker.isArrayType.gen(type));
  }

  /** Call signatures of a function type, or of each function in a union (`ReactNode | ((item: T) => ReactNode)`). */
  callSignaturesOf(type: Sync.Type): readonly Sync.Signature[] {
    const known = this.callSignatures.get(type.id);
    if (known) return known;
    const { TypeFlags, SignatureKind } = this.backend.sync;
    // (No literal, null or undefined is called: the checker is not asked about them.)
    const never = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike | TypeFlags.Void | TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Never;
    const members = (type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]).filter((member) => !(member.flags & never));
    const signatures = members.length < 2 ? members.flatMap((member) => this.checker.getSignaturesOfType(member, SignatureKind.Call))
      : this.api.batch(...members.map((member) => this.checker.getSignaturesOfType.gen(member, SignatureKind.Call))).flat();
    this.callSignatures.set(type.id, signatures);
    return signatures;
  }

  /**
   * The references to a symbol in one file, asked once per snapshot for every module that asks: a module's own
   * (`referencesTo`) and those it follows into another file (`usesOf`, `unreadUse`, a component's props). What each use
   * is (passed on, kept, called) is read from its parent, not from this list.
   */
  referencesInFile(file: string, symbol: Sync.Symbol): readonly Sync.NodeHandle[] {
    // The answer is of the file's text, whether the asker resolves a handle or only counts them: a
    // read of it by every frame that asks, the first or one that finds it here (see text-reads.ts).
    readText(file, (this.api as { client?: object }).client);
    let bySymbol = this.referencesByFile.get(file);
    if (!bySymbol) this.referencesByFile.set(file, bySymbol = new Map());
    let uses = bySymbol.get(symbol.id);
    if (!uses) bySymbol.set(symbol.id, uses = this.checker.getReferencesToSymbolInFile(file, symbol));
    return uses;
  }

  /**
   * Which of an object type's properties are looked at for schema data and functions: all of them, or of one with many
   * (props that extend an element's, `ComponentProps<'button'> & { todo: Todo }`: about 280), those the project declares.
   */
  mayHold(properties: readonly Sync.Symbol[]): readonly Sync.Symbol[] {
    return properties.length <= 64 ? properties
      : properties.filter(({ declarations }) => !declarations.length || declarations.some((declaration) => !isExternalPath(declaration.path)));
  }

  /** Declared types of symbols can be shared across all modules in this checker snapshot. */
  typesOfSymbols(symbols: readonly Sync.Symbol[]): Sync.Type[] {
    const missing = symbols.filter((symbol) => !this.symbolTypes.has(symbol));
    if (missing.length) {
      const types = this.checker.getTypeOfSymbol(missing);
      missing.forEach((symbol, index) => this.symbolTypes.set(symbol, types[index]!));
    }
    return symbols.map((symbol) => this.symbolTypes.get(symbol)!);
  }

  private parametersOf(signature: Sync.Signature): Map<number, Sync.Type> {
    let parameters = this.parameterTypes.get(signature.id);
    if (!parameters) this.parameterTypes.set(signature.id, parameters = new Map());
    return parameters;
  }

  parameterType(signature: Sync.Signature, index: number): Sync.Type {
    const parameters = this.parametersOf(signature);
    let type = parameters.get(index);
    if (!type) {
      type = this.checker.getParameterType(signature, index);
      parameters.set(index, type);
    }
    return type;
  }

  /** Resolve the aliases found by a module's batched name lookup together. */
  prefetchAliases(symbols: readonly (Sync.Symbol | undefined)[]): void {
    const missing = [...new Set(symbols)].filter((symbol): symbol is Sync.Symbol =>
      !!symbol && !!(symbol.flags & this.backend.sync.SymbolFlags.Alias) && !this.aliases.has(symbol));
    if (!missing.length) return;
    try {
      const targets = this.api.batch(...missing.map((symbol) => this.checker.getAliasedSymbol.gen(symbol)));
      missing.forEach((symbol, index) => this.aliases.set(symbol, targets[index]!));
    } catch {
      // Resolve individually when needed if this checker could not service the batch.
    }
  }

  /** The symbol an import or export alias stands for. */
  aliased(symbol: Sync.Symbol): Sync.Symbol {
    let target = this.aliases.get(symbol);
    if (!target) {
      target = this.checker.getAliasedSymbol(symbol);
      this.aliases.set(symbol, target);
    }
    return target;
  }

  /**
   * The schema object type a TS type is the generated type of, if any: an alias of an object type (`type Todo = { ... }`),
   * named by the alias (its object type's own symbol is `__type`), or an interface of that module, by its own name.
   */
  objectName(type: Sync.Type): string | undefined {
    let name = this.objectNames.get(type.id);
    if (name === undefined) {
      name = null;
      if (type.flags & this.backend.sync.TypeFlags.Object) {
        // The alias only of an object literal's type written in the generated module: no request for any other type.
        const own = type.getSymbol();
        const literal = own?.name === '__type' && own.declarations.some((declaration) => declaration.path === this.generatedPath);
        const symbol = literal ? type.getAliasSymbol() ?? own : own;
        if (
          symbol &&
          this.schema.possibleTypes(symbol.name).length === 1 &&
          !this.schema.isAbstract(symbol.name) &&
          symbol.declarations.some((declaration) => declaration.path === this.generatedPath)
        ) {
          name = symbol.name;
        }
      }
      this.objectNames.set(type.id, name);
    }
    return name ?? undefined;
  }

  /**
   * Whether the type is the generated `$Mutation` / `$Subscription` executor (possibly
   * nullable), whose method calls are operations.
   */
  executorKind(type: Sync.Type): ExecutorKind | undefined {
    let kind = this.executorKinds.get(type.id);
    if (kind === undefined) {
      kind = null;
      const { TypeFlags } = this.backend.sync;
      if (type.flags & TypeFlags.Union) {
        const kinds = new Set<ExecutorKind | undefined>();
        for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) {
          if (!(member.flags & (TypeFlags.Null | TypeFlags.Undefined))) kinds.add(this.executorKind(member));
        }
        const [only] = kinds;
        if (kinds.size === 1 && only) kind = only;
      } else if (type.flags & TypeFlags.Object) {
        const symbol = type.getSymbol();
        const name = symbol?.name === MUTATION_EXECUTOR ? 'mutation'
          : symbol?.name === SUBSCRIPTION_EXECUTOR || symbol?.name === SUBSCRIPTION_STREAM ? 'subscription'
          : undefined;
        if (name && symbol!.declarations.some((declaration) => declaration.path === this.generatedPath)) kind = name;
      }
      this.executorKinds.set(type.id, kind);
    }
    return kind ?? undefined;
  }

  /** Whether a type is one of the generated module's own interfaces by name (`$QueryDefinition`, `$Api`), possibly nullable. */
  private generated(type: Sync.Type, name: string | readonly string[]): boolean {
    const { TypeFlags } = this.backend.sync;
    if (type.flags & TypeFlags.Union) {
      const members = (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined)));
      return members.length > 0 && members.every((member) => this.generated(member, name));
    }
    if (!(type.flags & TypeFlags.Object)) return false;
    const symbol = type.getSymbol();
    return !!symbol && (typeof name === 'string' ? symbol.name === name : name.includes(symbol.name)) && symbol.declarations.some((declaration) => declaration.path === this.generatedPath);
  }

  /**
   * What `createContext()` of React or Preact returns: a library `Context<T>` with a
   * `Provider` (and a `Consumer`, which declarations written for a project may leave out).
   */
  isContext(type: Sync.Type): boolean {
    const symbol = type.getSymbol();
    if (symbol?.name !== 'Context' || !symbol.declarations.length) return false;
    if (!symbol.declarations.every((declaration) => isExternalPath(declaration.path))) return false;
    return this.checker.getPropertiesOfType(type).some((property) => property.name === 'Provider');
  }

  /** A provider can be named on its own: `const { Provider: Supply } = Get`. */
  providerValue(type: Sync.Type): Sync.Type | undefined {
    if (this.isContext(type)) return this.typeArguments(type)[0];
    const symbol = type.getSymbol();
    if (symbol?.name !== 'ProviderExoticComponent' && symbol?.name !== 'Provider') return undefined;
    if (!symbol.declarations.length || !symbol.declarations.every((d) => isExternalPath(d.path))) return undefined;
    // Preact's Provider<T>, or React's ProviderExoticComponent<ProviderProps<T>>.
    const [arg] = this.typeArguments(type);
    return arg && symbol.name === 'ProviderExoticComponent' ? this.propertyType(arg, 'value') : arg;
  }

  /** What `defineQuery()` returns: it names the data its callback reads, but holds none. */
  isDefinition(type: Sync.Type): boolean {
    let known = this.definitions.get(type.id);
    if (known === undefined) {
      known = this.generated(type, [QUERY_DEFINITION, PAGES_DEFINITION, PREVIOUS_PAGES_DEFINITION]);
      this.definitions.set(type.id, known);
    }
    return known;
  }

  /** What `definePages()` returns, either direction (a definition too, see `isDefinition`). */
  isFeedDefinition(type: Sync.Type): boolean {
    return this.generated(type, [PAGES_DEFINITION, PREVIOUS_PAGES_DEFINITION]);
  }

  /** What `connect(client).subscription` is: fields that return async iterables. */
  isStream(type: Sync.Type): boolean {
    return this.generated(type, SUBSCRIPTION_STREAM);
  }

  /** What `connect(client)` returns. */
  isApi(type: Sync.Type): boolean {
    let known = this.apis.get(type.id);
    if (known === undefined) {
      // `connect(signal)`'s api is one too: its calls are the same.
      known = this.generated(type, [API, SESSION_API]);
      this.apis.set(type.id, known);
    }
    return known;
  }

  /** The fixture of a mock client (`ClientFixture`, the runtime's `MockFixture<Query, ...>`): a test's own values, no data of a query. */
  isFixture(type: Sync.Type): boolean {
    if (!type.isTypeReference() || this.typeArguments(type).length !== 3) return false;
    const symbol = type.getSymbol();
    return symbol?.name === 'MockFixture' && symbol.declarations.length > 0 && symbol.declarations.every((declaration) => tactiqlPackageOf(declaration.path) === '@tactiql/runtime');
  }

  /**
   * Schema object typenames when the type *is* schema data: an object type, or a union
   * of them (abstract types, nullable fields). This reflects control-flow narrowing.
   */
  direct(type: Sync.Type): readonly string[] {
    let names = this.directNames.get(type.id);
    if (!names) {
      const { TypeFlags } = this.backend.sync;
      if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
        const set = new Set<string>();
        for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) {
          for (const name of this.direct(member)) set.add(name);
        }
        names = set.size ? [...set].sort() : NONE;
      } else if (type.flags & TypeFlags.TypeParameter) {
        const constraint = this.constraintOf(type);
        names = constraint.id !== type.id ? this.direct(constraint) : NONE;
      } else if (type.flags & TypeFlags.Substitution) {
        // `NoInfer<Todo>`, which a library's props give a function written in them (react-data-grid's `renderCell: ({ row })
        // => ...` gets `RenderCellContentProps<NoInfer<Todo>>`): the type it stands for.
        const base = (type as Sync.SubstitutionType).getBaseType();
        names = base.id !== type.id ? this.direct(base) : NONE;
      } else {
        const name = this.objectName(type);
        names = name ? [name] : type.isMappedType() ? this.mappedOver(type) : this.copyOf(type);
      }
      this.directNames.set(type.id, names);
    }
    return names;
  }

  /**
   * A copy of the data (`{ ...todo }`, `{ ...todo, selected: true }`, what a helper or a `map` callback makes so): an object
   * literal's type with the `__typename` of schema object types (as the generated types have) and every field of each. Or
   * the rest of the data (`const { id, ...rest } = todo`): its type keeps `__typename` and has only fields of them. A value
   * of it is the data copied, read where it is read, as `Todo & { selected: boolean }` is (`direct`).
   */
  copyOf(type: Sync.Type): readonly string[] {
    const { TypeFlags, ObjectFlags, SymbolFlags } = this.backend.sync;
    const { SyntaxKind } = this.backend.ast;
    if (!(type.flags & TypeFlags.Object) || !((type as Sync.ObjectType).objectFlags & (ObjectFlags.ObjectLiteral | ObjectFlags.Anonymous))) return NONE;
    // Made by an object literal with a spread in it (a spread's type is the literal's, also as a `map` callback's rows), or
    // by a rest element: its symbol, the kind of its declaration and its syntax are known here, so a function's type, a type
    // written out and a literal of its own fields (`{ limit: 2 }`) ask the checker nothing.
    const symbol = type.getSymbol();
    const declaration = symbol?.declarations[0];
    let rest = false;
    if (symbol && symbol.flags & SymbolFlags.ObjectLiteral && declaration?.kind === SyntaxKind.ObjectLiteralExpression) {
      const literal = declaration.resolve() as Ast.ObjectLiteralExpression | undefined;
      if (!literal?.properties.some((property) => property.kind === SyntaxKind.SpreadAssignment)) return NONE;
    } else if (symbol && symbol.flags & SymbolFlags.Variable && declaration?.kind === SyntaxKind.BindingElement) {
      if (!(declaration.resolve() as Ast.BindingElement | undefined)?.dotDotDotToken) return NONE;
      rest = true;
    } else {
      return NONE;
    }
    const typename = this.propertyType(type, '__typename');
    if (!typename) return NONE;
    const literals = typename.flags & TypeFlags.Union ? (typename as Sync.UnionOrIntersectionType).getTypes() : [typename];
    const names = literals.map((literal) => literal.isStringLiteralType() ? (literal as Sync.StringLiteralType).value : undefined);
    if (!names.length || names.some((name) => name === undefined)) return NONE;
    const properties = this.checker.getPropertiesOfType(type);
    // A second GraphQL client can have the same schema and even the same __typename.
    // Spreads and rest keep the original fields' declarations. Only rule out a copy
    // when every declaration is known and every one belongs to another type.
    if (properties.every((property) => property.declarations.length &&
      property.declarations.every((field) => field.path !== this.generatedPath))) return NONE;
    const own = properties.map((property) => property.name);
    return names.every((name) => {
      const named = this.schema.type(name!);
      if (!named || !('getInterfaces' in named)) return false;
      const fields = named.getFields();
      return rest ? own.every((property) => property === '__typename' || property in fields) : Object.keys(fields).every((field) => own.includes(field));
    }) ? [...new Set(names as string[])].sort() : NONE;
  }

  /**
   * A type a library makes of a row type by mapping every one of its fields (`Readonly<R>`, `Partial<R>`, `Required<R>`,
   * `{ [K in keyof R]: R[K] }` of a `Simplify<R>`): a value of it is the row's data, as `R & {}` is. Not one that keeps
   * some fields (`Pick<Todo, 'id'>`, `Omit<...>`) or renames them (`as`): a parameter typed so says which fields it reads.
   */
  private mappedOver(type: Sync.MappedType): readonly string[] {
    if (type.getNameType()) return NONE;
    // Each value is `Todo[K]` (`Partial`'s, `Todo[K] | undefined`; not `{ [K in keyof Todo]: boolean }`), and every field
    // of `Todo` is a key (not `Record<string, Todo>`, or `Pick`).
    const { TypeFlags } = this.backend.sync;
    const values = type.getTemplateType();
    const template = values.flags & TypeFlags.Union
      ? (values as Sync.UnionOrIntersectionType).getTypes().filter((each) => !(each.flags & (TypeFlags.Undefined | TypeFlags.Null)))
      : [values];
    // (Or the deep form, each value a type made of `Todo[K]` that keeps its shape: immer's `{ -readonly [K in keyof T]:
    // Draft<T[K]> }`, valtio's `Snapshot<T[K]>`, react-hook-form's `DeepPartial<T[K]>`. Not one that makes something else of
    // it, as the fixture of a subscription's `AsyncIterable<T[K]> | ((args) => ...)`: see `keepsShape`.)
    const value = template.length === 1 ? template[0]! : undefined;
    const access = !value || value.isIndexedAccessType() ? value
      : value.getAliasTypeArguments()[0]?.isIndexedAccessType() ? value.getAliasTypeArguments()[0]
      : value.isConditionalType() && value.getCheckType().isIndexedAccessType() ? value.getCheckType() : undefined;
    // A mapped type, or a conditional with a branch that is the value as it is (`T extends Primitive ? T : ...`), in its own
    // branches or a branch nested in them.
    const keepsShape = (each: Sync.Type, access: Sync.Type, depth: number): boolean => {
      if (each.id === access.id || each.isMappedType()) return true;
      if (depth > 6 || !each.isConditionalType()) return false;
      const check = each.getCheckType();
      return [each.getTrueType(), each.getFalseType()].some((branch) => branch.id === check.id || keepsShape(branch, access, depth + 1));
    };
    if (!value || !access?.isIndexedAccessType() || access.getIndexType().id !== type.getTypeParameter().id) return NONE;
    const mapped = access.getObjectType();
    // Whether it is schema data at all comes first: a library's own types (zod's, a form's) have branches without end to walk.
    const names = this.direct(mapped);
    if (names.length !== 1 || (value !== access && !keepsShape(value, access, 0))) return NONE;
    const fields = new Set(this.checker.getPropertiesOfType(type).map((property) => property.name));
    const own = this.checker.getPropertiesOfType(mapped);
    return own.length > 0 && own.every((property) => fields.has(property.name)) ? names : NONE;
  }

  /**
   * Whether every value of this type is a schema object (or null/undefined): an object
   * type, or a union of them. Then its properties are typed as the schema says.
   */
  onlyObjects(type: Sync.Type): boolean {
    const { TypeFlags } = this.backend.sync;
    if (type.flags & TypeFlags.Union) {
      const members = (type as Sync.UnionOrIntersectionType).getTypes();
      return members.some((member) => !!this.objectName(member)) &&
        members.every((member) => !!this.objectName(member) || !!(member.flags & (TypeFlags.Null | TypeFlags.Undefined)));
    }
    return !!this.objectName(type);
  }

  /**
   * Schema object typenames a value of this type can hold on to: the type itself, or
   * what it wraps (arrays, tuples, promises and other generic containers).
   */
  carried(type: Sync.Type, depth = 0): readonly string[] {
    let names = this.carriedNames.get(type.id);
    if (!names) {
      const { TypeFlags, ObjectFlags } = this.backend.sync;
      // (All it asks at once: a list asks for its symbol, whether it is one and its items.)
      if (depth === 0 && (type.flags & (TypeFlags.Union | TypeFlags.Intersection) || type.isTypeReference())) this.prefetchCarried([type]);
      const set = new Set<string>(this.direct(type));
      if (depth < 4) {
        if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
          for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) {
            for (const name of this.carried(member, depth + 1)) set.add(name);
          }
        } else if (
          type.flags & TypeFlags.Object &&
          (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference &&
          // A definition names the type of what its callback reads, but holds no data.
          !this.isDefinition(type) &&
          // A context names the type of its value, but holds none: its readers read through it (see `dataContext`).
          !this.isContext(type) &&
          // A test's fixture names the schema's roots, and holds what the test wrote.
          !this.isFixture(type)
        ) {
          if (this.isProjectGeneric(type)) {
            // A generic type of the project holds what its structure holds (see `heldTypes`).
            for (const held of this.heldTypes(type)) for (const name of this.carried(held, depth + 1)) set.add(name);
          } else {
            for (const argument of this.typeArguments(type)) {
              for (const name of this.carried(argument, depth + 1)) set.add(name);
            }
          }
        }
      }
      names = set.size ? [...set].sort() : NONE;
      // Only cache complete answers; depth-limited ones may be partial.
      if (depth === 0) this.carriedNames.set(type.id, names);
    }
    return names;
  }

  /**
   * What `carried` asks of each of these types, asked for all of them together: the walks go down side by side, and each
   * step of all of them is one round trip. It decides nothing: `carried` then finds the answers kept.
   */
  prefetchCarried(types: readonly Sync.Type[]): void {
    const pending = [...new Map(types.map((type) => [type.id, type])).values()].filter((type) => !this.carriedNames.has(type.id));
    if (!pending.length) return;
    const met = new Set<number>();
    try {
      this.api.batch(...pending.map((type) => this.fetchCarried(type, 0, met)));
    } catch {
      // A prefetch only saves round trips: what it did not answer is asked one by one.
    }
  }

  private *fetchCarried(type: Sync.Type, depth: number, met: Set<number>): Asking {
    if (met.has(type.id) || this.carriedNames.has(type.id)) return;
    met.add(type.id);
    const { TypeFlags, ObjectFlags, all } = this.backend.sync;
    let inside: readonly Sync.Type[] = [];
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      inside = yield* (type as Sync.UnionOrIntersectionType).getTypes.gen();
    } else if (type.flags & TypeFlags.Object) {
      const reference = !!((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference);
      const asks: Asking[] = [this.fetchSymbol(type)];
      if (reference && !this.arrays.has(type.id)) asks.push(this.prefetchArray(type));
      if (type.isTypeReference() && !this.argumentsByType.has(type.id)) asks.push(this.fetchArguments(type));
      yield* all(...asks);
      if (type.isMappedType()) yield* this.fetchMappedOver(type);
      if (!reference) return;
      inside = this.argumentsByType.get(type.id) ?? [];
    } else if (type.flags & TypeFlags.TypeParameter) {
      // (`direct` answers for a type parameter by what it extends.)
      yield* this.prefetchConstraint(type);
      const constraint = this.constraints.get(type.id)!;
      if (constraint.flags & TypeFlags.Object) yield* constraint.getSymbol.gen();
    }
    if (depth < 4 && inside.length) yield* all(...inside.map((each) => this.fetchCarried(each, depth + 1, met)));
  }

  private *fetchSymbol(type: Sync.Type): Asking {
    yield* type.getSymbol.gen();
  }

  private *fetchArguments(type: Sync.TypeReference): Asking {
    this.argumentsByType.set(type.id, yield* this.checker.getTypeArguments.gen(type));
  }

  /** What `mappedOver` asks of a mapped type, as far as the type it is mapped over. */
  private *fetchMappedOver(type: Sync.MappedType): Asking {
    if (this.directNames.has(type.id) || (yield* type.getNameType.gen())) return;
    const { TypeFlags, all } = this.backend.sync;
    const values = yield* type.getTemplateType.gen();
    const members = values.flags & TypeFlags.Union ? yield* (values as Sync.UnionOrIntersectionType).getTypes.gen() : [values];
    const [value, more] = members.filter((each) => !(each.flags & (TypeFlags.Undefined | TypeFlags.Null)));
    if (!value || more) return;
    const checked = value.isConditionalType() ? yield* value.getCheckType.gen() : value;
    if (!checked.isIndexedAccessType()) return;
    yield* all(checked.getIndexType.gen(), type.getTypeParameter.gen());
    const over = yield* checked.getObjectType.gen();
    if (over.flags & TypeFlags.Object) yield* over.getSymbol.gen();
  }

  /**
   * What a walk down containers (`containerChildren`, as far as `depth` levels) asks below a type, a level at a time: a few
   * round trips for each level, not a few for each type. It decides nothing, as `prefetchCarried`.
   */
  prefetchContainers(type: Sync.Type, depth: number): void {
    const { TypeFlags, ObjectFlags } = this.backend.sync;
    const met = new Set<number>([type.id]);
    let level: Sync.Type[] = [type];
    try {
      for (let at = 0; level.length; at++) {
        const unions = level.filter((each) => each.flags & TypeFlags.Union) as Sync.UnionOrIntersectionType[];
        if (unions.length > 1) this.api.batch(...unions.map((each) => each.getTypes.gen()));
        // The members of a union are on its own level.
        for (let index = 0; index < level.length; index++) {
          const each = level[index]!;
          if (!(each.flags & TypeFlags.Union)) continue;
          for (const member of (each as Sync.UnionOrIntersectionType).getTypes()) if (!met.has(member.id)) {
            met.add(member.id);
            level.push(member);
          }
        }
        this.prefetchCarried(level);
        if (at >= depth) return;
        const open = level.filter((each) => each.flags & TypeFlags.Object && !this.childrenByType.has(each.id) && !this.direct(each).length);
        // Of one type only its signatures are left to ask, which the walk below does with no batch around them.
        if (open.length > 1) this.prefetchInputs(open);
        const records = open.filter((each) => !((each as Sync.ObjectType).objectFlags & ObjectFlags.Reference) && !this.callSignaturesOf(each).length);
        if (records.length > 1) {
          const members = this.api.batch(...records.map((each) => each.getProperties.gen()), ...records.map((each) => each.getIndexInfos.gen())) as (readonly Sync.Symbol[])[];
          this.typesOfSymbols(members.slice(0, records.length).flatMap((properties) => this.mayHold(properties)));
        }
        const next: Sync.Type[] = [];
        for (const each of level) if (each.flags & TypeFlags.Object && !this.direct(each).length) for (const child of this.containerChildren(each)) if (!met.has(child.id)) {
          met.add(child.id);
          next.push(child);
        }
        level = next;
      }
    } catch {
      // As above: the walk asks for what is missing.
    }
  }

  /**
   * Whether a type is an instance of a generic interface, class or type alias declared in
   * the project (not a list, and not one of a library, whose containers `Promise<T>`,
   * `Map<K, V>` or `ReadonlySignal<T>` are taken to hold their type arguments).
   */
  private isProjectGeneric(type: Sync.Type): boolean {
    if (this.isList(type)) return false;
    if (!this.typeArguments(type).length) return false;
    const declarations = type.getSymbol()?.declarations ?? [];
    return declarations.length > 0 && declarations.every((declaration) =>
      !isExternalPath(declaration.path) && declaration.path !== this.generatedPath);
  }

  /**
   * The type arguments of a type reference (`Todo[]`, a tuple, `Map<K, V>`); none of any other type. The checker answers
   * only for a reference: asked of another (an intersection, `ColumnDef<TData>[] & [...TColumns]` of TanStack Table 9,
   * which `isList` takes for a list) its process panics and the compile stops. `isTypeReference` reads the type's own
   * flags (an object type with `ObjectFlags.Reference`), with no round trip.
   */
  typeArguments(type: Sync.Type): readonly Sync.Type[] {
    let args = this.argumentsByType.get(type.id);
    if (!args) this.argumentsByType.set(type.id, (args = type.isTypeReference() ? this.checker.getTypeArguments(type) : []));
    return args;
  }

  /** Each return summary asks what the result carries. Warm the checker's
   * symbol and union caches together before the summaries follow their reads. */
  prefetchReturns(types: readonly Sync.Type[]): void {
    if (types.length < 2) return;
    const { TypeFlags } = this.backend.sync;
    const pending = [...new Set(types)].filter((type) => !this.directNames.has(type.id));
    if (pending.length < 2) return;
    try {
      this.api.batch(
        ...pending.filter((type) => type.flags & TypeFlags.Object).map((type) => type.getSymbol.gen()),
        ...pending.filter((type) => type.flags & (TypeFlags.Union | TypeFlags.Intersection))
          .map((type) => (type as Sync.UnionOrIntersectionType).getTypes.gen()),
      );
    } catch {
      // direct asks for any missing symbols and members as it reaches them.
    }
  }

  /** A record can hold data under named properties and index signatures. The
   * checker caches both on the type, including an empty answer for either one. */
  recordMembers(type: Sync.Type) {
    return this.api.batch(type.getProperties.gen(), type.getIndexInfos.gen());
  }

  /** The next types in a search for schema data in containers. Only the immediate
   * children are cached: the walk's depth and visited set belong to its caller. */
  containerChildren(type: Sync.Type): readonly Sync.Type[] {
    const known = this.childrenByType.get(type.id);
    if (known) return known;
    if (this.isFixture(type)) {
      this.childrenByType.set(type.id, []);
      return [];
    }
    const { ObjectFlags } = this.backend.sync;
    const flags = (type as Sync.ObjectType).objectFlags;
    const children: Sync.Type[] = [];
    if (flags & ObjectFlags.Reference) children.push(...this.typeArguments(type));
    const lookInside = !(flags & ObjectFlags.Reference) || (!this.isList(type) && !!(flags & ObjectFlags.Anonymous));
    if (lookInside && !this.callSignaturesOf(type).length) {
      const [properties, indexes] = this.recordMembers(type);
      for (const info of indexes) children.push(info.valueType);
      const holding = this.mayHold(properties);
      if (holding.length) children.push(...this.typesOfSymbols(holding));
    }
    this.childrenByType.set(type.id, children);
    return children;
  }

  /**
   * The types an instance of a project generic holds: those of its properties and index
   * signatures, and what its methods and function-typed properties return. A type
   * argument that only appears where a function takes it (`cell: (row: Row) => string`
   * of `Column<Row>`) is consumed, not held. One round trip for the property types, one
   * for every member's signatures, one for every signature's return type: in order, a
   * member with no signature standing for itself. An optional method is a method. Also what a package's class given data whole is taken to hold (see
   * `consumedWhole`).
   */
  heldTypes(type: Sync.Type): readonly Sync.Type[] {
    const known = this.heldIn.get(type.id);
    if (known) return known;
    const out: Sync.Type[] = [];
    const [properties, indexes] = this.recordMembers(type);
    const members: Sync.Type[] = properties.length ? [...this.typesOfSymbols(properties)] : [];
    for (const info of indexes) members.push(info.valueType);
    if (members.length) {
      const { SignatureKind, TypeFlags } = this.backend.sync;
      // An optional method (`first?(): T`) is typed with undefined beside it, which has no signatures: its signatures are
      // those of what it is when it is there, asked in one more round trip where a member is a union.
      const unions = members.filter((member) => member.flags & TypeFlags.Union);
      const present = unions.length ? this.api.batch(...unions.map((member) => this.checker.getNonNullableType.gen(member))) : [];
      const callable = members.map((member) => (member.flags & TypeFlags.Union ? present[unions.indexOf(member)]! : member));
      const groups = this.api.batch(...callable.map((member) => this.checker.getSignaturesOfType.gen(member, SignatureKind.Call)));
      const signatures = groups.flat();
      const returns = signatures.length ? this.api.batch(...signatures.map((signature) => this.checker.getReturnTypeOfSignature.gen(signature))) : [];
      let next = 0;
      members.forEach((member, index) => {
        const group = groups[index]!;
        if (group.length) for (let each = 0; each < group.length; each++) out.push(returns[next++]!);
        else out.push(member);
      });
    }
    this.heldIn.set(type.id, out);
    return out;
  }

  /**
   * Every property name a value of this type may hold, at any depth: what a write must
   * not touch for the value to stay as it was. A list holds `index` and `length`; an
   * index signature, `any`, `unknown` or a type parameter may hold any name.
   */
  deepNames(type: Sync.Type): PropertyNames {
    const known = this.deepNamesOf.get(type.id);
    if (known) return known;
    const names = new Set<string>();
    let index = false;
    let any = false;
    const seen = new Set<number>([type.id]);
    const queue: Sync.Type[] = [type];
    while (queue.length && !any) {
      if (seen.size > MAX_NAMED_TYPES) {
        any = true;
        break;
      }
      const next = queue.pop()!;
      if (queue.length && !this.ownNames.has(next.id)) this.prefetchNames([next, ...queue]);
      const own = this.namesOf(next);
      for (const name of own.names) names.add(name);
      index ||= own.index;
      any ||= own.any;
      for (const child of own.children) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        queue.push(child);
      }
    }
    const out: PropertyNames = { names, ...(index ? { index } : {}), ...(any ? { any } : {}) };
    this.deepNamesOf.set(type.id, out);
    return out;
  }

  /** What `namesOf` asks of each of these types, in a few round trips for all of them. It decides nothing. */
  private prefetchNames(types: readonly Sync.Type[]): void {
    const { TypeFlags } = this.backend.sync;
    const missing = types.filter((type) => !this.ownNames.has(type.id));
    const mixed = missing.filter((type) => type.flags & (TypeFlags.Union | TypeFlags.Intersection)) as Sync.UnionOrIntersectionType[];
    if (mixed.length > 1) this.api.batch(...mixed.map((type) => type.getTypes.gen()));
    const objects = missing.filter((type) => type.flags & TypeFlags.Object);
    if (objects.length < 2) return;
    const unknown = objects.filter((type) => !this.arrays.has(type.id));
    if (unknown.length > 1) this.api.batch(...unknown.map((type) => this.prefetchArray(type)));
    this.prefetchArguments(objects.filter((type) => this.isList(type)));
    const records = objects.filter((type) => !this.isList(type));
    if (records.length < 2) return;
    this.api.batch(...records.map((type) => this.checker.getIndexInfosOfType.gen(type)));
    const closed = records.filter((type) => !this.checker.getIndexInfosOfType(type).length);
    if (closed.length) this.typesOfSymbols(this.propertiesOfTypes(closed).flat());
  }

  private namesOf(type: Sync.Type): OwnNames {
    let own = this.ownNames.get(type.id);
    if (own) return own;
    const { TypeFlags, ObjectFlags } = this.backend.sync;
    const loose = TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.NonPrimitive |
      TypeFlags.IndexedAccess | TypeFlags.Conditional | TypeFlags.Substitution;
    if (type.flags & loose) own = { names: [], index: false, any: true, children: [] };
    else if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      own = { names: [], index: false, any: false, children: (type as Sync.UnionOrIntersectionType).getTypes() };
    } else if (!(type.flags & TypeFlags.Object)) own = { names: [], index: false, any: false, children: [] };
    else if (this.isList(type)) {
      const reference = (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference;
      own = { names: ['length'], index: true, any: false, children: reference ? this.typeArguments(type) : [] };
    } else if (this.checker.getIndexInfosOfType(type).length) own = { names: [], index: false, any: true, children: [] };
    else {
      const properties = this.checker.getPropertiesOfType(type);
      own = { names: properties.map((property) => property.name), index: false, any: false, children: properties.length ? this.typesOfSymbols(properties) : [] };
    }
    this.ownNames.set(type.id, own);
    return own;
  }
}
