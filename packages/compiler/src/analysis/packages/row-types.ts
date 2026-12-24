/**
 * Where in a package's types the rows are, and the columns, helpers and items that are typed by them.
 */
import type { CallLike, FnNode, Input } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { AnyPlaces } from './any-places.ts';

export abstract class RowTypes extends AnyPlaces {
  /** Whether a string at a position of this declared type names a field of data typed by one of the `tied` type parameters (in `KeyedCallbacks`). */
  protected abstract keyPosition(type: Sync.Type, tied: ReadonlySet<number>, depth: number, strict?: boolean): boolean;

  /**
   * The TypeScript types the rows hold at `path` (a list's items by an index, or by the next name), each member of a union
   * apart; undefined where one is any or unknown, which may hold any name.
   */
  private rowsAt(rows: Sync.Type, path: readonly string[]): Sync.Type[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    let current: Sync.Type[] = [rows];
    for (const step of path) {
      const next: Sync.Type[] = [];
      for (const member of this.unionMembers(current)) {
        if (member.flags & (TypeFlags.Any | TypeFlags.Unknown)) return undefined;
        const items = this.facts.isList(member) ? this.listItemTypes(member) : [];
        if (items.length && /^\d+$/.test(step)) next.push(...items);
        for (const owner of items.length ? items : [member]) {
          const property = owner.flags & TypeFlags.Object || owner.flags & TypeFlags.Intersection ? this.facts.propertyType(owner, step) : undefined;
          if (property) next.push(property);
        }
      }
      current = next;
    }
    return this.unionMembers(current);
  }

  /** The names of the properties the TypeScript types of the rows have at `path`; undefined where they may have any. */
  protected rowsNames(rows: Sync.Type, path: readonly string[]): string[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const types = this.rowsAt(rows, path);
    if (!types || types.some((type) => type.flags & (TypeFlags.Any | TypeFlags.Unknown))) return undefined;
    return types.flatMap((type) => type.flags & (TypeFlags.Object | TypeFlags.Intersection) ? this.checker.getPropertiesOfType(type).map((property) => property.name) : []);
  }

  /** Whether a value is an item of a list written in place (`['text', 'x']`), through parentheses and casts. */
  protected inList(value: Ast.Node): boolean {
    const k = this.kind;
    let parent = value.parent;
    while (parent && (parent.kind === k.ParenthesizedExpression || parent.kind === k.AsExpression || parent.kind === k.SatisfiesExpression ||
      parent.kind === k.NonNullExpression || parent.kind === k.TypeAssertionExpression)) parent = parent.parent;
    return parent?.kind === k.ArrayLiteralExpression || parent?.kind === k.SpreadElement;
  }

  /** The declared type of a property of an object type (each member of a union that has it), generic or not. */
  protected genericMember(types: readonly Sync.Type[], name: string): Sync.Type[] {
    return this.unionMembers(types).flatMap((member) => {
      if (!(member.flags & (this.host.backend.sync.TypeFlags.Object | this.host.backend.sync.TypeFlags.Intersection))) return [];
      const property = this.facts.propertyType(member, name);
      return property ? [property] : [];
    });
  }

  /** The declared type of the items of a list type, or of each member of a union that is one (`Many<X>`: `X`). */
  protected genericElement(types: readonly Sync.Type[]): Sync.Type[] {
    return this.unionMembers(types).flatMap((member) => this.listItemTypes(member));
  }

  /** The item types of a list, also one intersected with a function (a list field with optional arguments) or with more (`ColumnDef<TData>[] & [...TColumns]` of TanStack Table 9): those of each list in it. */
  protected listItemTypes(type: Sync.Type): Sync.Type[] {
    if (!this.facts.isList(type)) return [];
    if (type.flags & this.host.backend.sync.TypeFlags.Intersection) {
      return (type as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => this.listItemTypes(member));
    }
    return [...this.facts.typeArguments(type)];
  }

  /** The members of each type, a union taken apart, without null and undefined. */
  protected unionMembers(types: readonly Sync.Type[]): Sync.Type[] {
    return types.flatMap((type) => {
      const object = this.withoutNullish(type);
      return object.flags & this.host.backend.sync.TypeFlags.Union ? [...(object as Sync.UnionOrIntersectionType).getTypes()] : [object];
    });
  }

  /**
   * The schema types a value holds, as `carried` says, and also through the properties of an object it is typed as
   * (`{ todo: Todo }`, a class component's `Readonly<{ todo: Todo }>` props): what a library given it may read.
   */
  protected heldData(type: Sync.Type, depth: number): readonly string[] {
    const carried = this.facts.carried(type);
    if (carried.length || depth > 2) return carried;
    const { TypeFlags } = this.host.backend.sync;
    const held = new Set<string>();
    for (const member of this.unionMembers([type])) {
      if (!(member.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.isList(member) || this.facts.callSignaturesOf(member).length) continue;
      const properties = this.facts.mayHold(this.checker.getPropertiesOfType(member));
      for (const property of properties) for (const name of this.heldData(this.checker.getTypeOfSymbol(property), depth + 1)) held.add(name);
    }
    return [...held].sort();
  }

  /** Whether a type is built from a type parameter: it, a type or alias applied to it, `keyof` it, a list of it. */
  protected typeMentions(type: Sync.Type, parameter: number, depth: number): boolean {
    if (depth > 6) return false;
    if (type.id === parameter) return true;
    const { TypeFlags } = this.host.backend.sync;
    const next = (each: Sync.Type | undefined) => !!each && this.typeMentions(each, parameter, depth + 1);
    if (type.getAliasTypeArguments().some(next)) return true;
    if (type.flags & TypeFlags.UnionOrIntersection) return (type as Sync.UnionOrIntersectionType).getTypes().some(next);
    if (type.isIndexType()) return next(type.getTarget());
    if (type.isIndexedAccessType()) return next(type.getObjectType());
    if (type.isTypeParameter()) return next(type.getConstraint());
    // `NoInfer<R>` (react-data-grid's `columns: readonly ColumnOrColumnGroup<NoInfer<R>>[]`): `R`.
    if (type.flags & TypeFlags.Substitution) return next((type as Sync.SubstitutionType).getBaseType());
    if (type.isTypeReference()) return this.checker.getTypeArguments(type).some(next);
    // `T extends unknown ? keyof T : never`, `{ [K in keyof T]: [K, T[K]] }`.
    if (type.isConditionalType()) return [type.getCheckType(), type.getTrueType(), type.getFalseType()].some(next);
    if (type.isMappedType()) return next(type.getConstraintType()) || next(type.getTemplateType());
    return false;
  }

  /** `useMemo(() => value, deps)`: the value its factory returns, when it returns one expression. */
  protected memoValue(call: Ast.CallExpression): Ast.Node | undefined {
    if (this.hookName(call.expression) !== 'useMemo') return undefined;
    const factory = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!factory || !this.isFunctionLiteral(factory)) return undefined;
    const returned = this.returnedExpressions(factory as FnNode);
    return returned?.length === 1 ? returned[0] : undefined;
  }

  /**
   * For `libraryKeys`: whether a value is one the code makes that holds no schema data, only what names or reads it:
   * literals, lists and objects of them, functions, a `const` of one in this module that no code adds to, `useMemo` of
   * one, and what a call of code out of sight makes of them (a column helper's `accessor('title')`, `display({ id })`):
   * code out of sight cannot make up schema data (unless it is handed a function). Not another module's `const`: what its functions read is not followed
   * from here, and `registryHandedOut` says so (TACTIQL1055).
   */
  protected madeColumns(expression: Ast.Node, depth: number): boolean {
    const k = this.kind;
    if (depth > 8) return false;
    const value = this.skipOuter(expression);
    if (value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral || value.kind === k.NumericLiteral ||
      value.kind === k.TrueKeyword || value.kind === k.FalseKeyword || value.kind === k.NullKeyword || this.isFunctionLiteral(value)) return true;
    if (value.kind === k.ArrayLiteralExpression) {
      return (value as Ast.ArrayLiteralExpression).elements.every((element) =>
        this.madeColumns(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, depth + 1));
    }
    if (value.kind === k.ObjectLiteralExpression) {
      return (value as Ast.ObjectLiteralExpression).properties.every((property) =>
        property.kind === k.PropertyAssignment ? this.madeColumns((property as Ast.PropertyAssignment).initializer, depth + 1)
          : property.kind === k.ShorthandPropertyAssignment ? this.madeColumns((property as Ast.ShorthandPropertyAssignment).name, depth + 1)
          : property.kind === k.MethodDeclaration);
    }
    if (value.kind === k.Identifier) {
      const declaration = this.declarationOf(value);
      if (!declaration || declaration.getSourceFile().fileName !== this.file) return false;
      const variable = declaration.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? declaration as Ast.VariableDeclaration : undefined;
      const initializer = variable && !this.host.listWriter(variable) ? variable.initializer : undefined;
      return !!initializer && this.madeColumns(initializer, depth + 1);
    }
    if (value.kind !== k.CallExpression) return false;
    const memo = this.memoValue(value as Ast.CallExpression);
    if (memo) return this.madeColumns(memo, depth + 1);
    // Every function the callee may be is the library's (`mayBeProjectFunction`, not the checker's one).
    if (this.mayBeProjectFunction((value as Ast.CallExpression).expression)) return false;
    // A function handed to it (`helper.accessor((todo) => todo.author.name, ...)`) is called where the column meets the
    // table, which is not followed: the handoff stays what the callback's report points at.
    return (value as Ast.CallExpression).arguments.every((argument) => argument.kind !== k.SpreadElement &&
      !this.isFunctionLiteral(this.skipOuter(argument)) && this.madeColumns(argument, depth + 1));
  }

  /** For `libraryKeys`: whether a call is handed schema data besides `input`, as an argument or a property of an object written as one. */
  protected callHasData(node: CallLike, input: Input): boolean {
    const k = this.kind;
    const values: Ast.Node[] = [];
    const add = (value: Ast.Node | undefined) => {
      const inner = value && this.skipOuter(value);
      if (!inner) return;
      if (inner.kind === k.ObjectLiteralExpression) {
        for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.PropertyAssignment) values.push((property as Ast.PropertyAssignment).initializer);
          else if (property.kind === k.ShorthandPropertyAssignment) values.push((property as Ast.ShorthandPropertyAssignment).name);
        }
      } else values.push(inner);
    };
    if (this.isCallLike(node)) for (const argument of (node as Ast.CallExpression).arguments ?? []) add(argument);
    else for (const attribute of (node as Ast.JsxOpeningLikeElement).attributes.properties) {
      const initializer = attribute.kind === k.JsxAttribute ? (attribute as Ast.JsxAttribute).initializer : undefined;
      add(initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined);
    }
    return values.some((value) => !same(this.skipOuter(value), this.skipOuter(input.expression)) && this.resolve(value).targets.length > 0);
  }

  /**
   * For `libraryColumn`: the type parameters of the type a helper's method is declared in that the declared types name
   * (`TFeatures` and `TData` of `ColumnHelper<TFeatures, TData>`, in `ReadonlyArray<ColumnDef<TFeatures, TData>>`), each with
   * what the receiver's type gives it (`createColumnHelper<typeof features, Todo>()`: `TData` is `Todo`), matched by name
   * to the type alias or interface the receiver's type is, whatever they are called; each given the rows' type ties (see
   * `libraryKeys`). None where the receiver's type says no such thing.
   */
  private helperTies(call: Ast.CallExpression, declared: readonly Sync.Type[], own: ReadonlySet<number>): { id: number; type: Sync.Type }[] {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.PropertyAccessExpression) return [];
    const receiver = this.withoutNullish(this.typeAt((callee as Ast.PropertyAccessExpression).expression));
    const alias = receiver.getAliasSymbol();
    const symbol = alias ?? receiver.getSymbol();
    const args = alias ? receiver.getAliasTypeArguments() : this.facts.typeArguments(receiver);
    const declaration = symbol?.declarations[0]?.resolve() as { typeParameters?: readonly Ast.TypeParameterDeclaration[] } | undefined;
    const names = (declaration?.typeParameters ?? []).map((parameter) => parameter.name.text);
    if (!names.length || names.length !== args.length) return [];
    const found = new Map<number, Sync.Type>();
    const gather = (type: Sync.Type | undefined, depth: number): void => {
      if (!type || depth > 6) return;
      if (type.isTypeParameter()) {
        // (The method's own, `<TColumns>`, is none of them, even under the same name.)
        const at = own.has(type.id) ? -1 : names.indexOf(type.getSymbol()?.name ?? '');
        if (at >= 0) found.set(type.id, args[at]!);
        return;
      }
      for (const arg of type.getAliasTypeArguments()) gather(arg, depth + 1);
      if (this.facts.isList(type)) for (const item of this.listItemTypes(type)) gather(item, depth + 1);
      if (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection) for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) gather(member, depth + 1);
    };
    for (const type of declared) gather(type, 0);
    return [...found].map(([id, type]) => ({ id, type }));
  }

  /**
   * For `libraryKeys`: a value made by a call of code out of sight (`helper.accessor('text', { header })` of TanStack's
   * column helper, declared `accessor<K extends keyof T>(key: K, ...)`). Each argument at a position its declaration
   * types `keyof` something names fields: `key` is given it. A function it is given reads the data itself, as any
   * callback: followed, or reported where it is handed (`groupKept`). Any other argument is given to `other` (the
   * rest of a column's definition, whose functions the table calls with its rows). True when a key or a function says what
   * the value holds.
   */
  protected libraryColumn(call: Ast.CallExpression, key: (argument: Ast.Node) => void,
    other?: (argument: Ast.Node, declared: readonly Sync.Type[], ties: readonly { id: number; type: Sync.Type }[]) => void): boolean {
    const k = this.kind;
    const made = this.signatureOf(call);
    const handle = this.checker.isUnknownSignature(made) ? undefined : made.declaration;
    if (!handle || !isExternalPath(handle.path)) return false;
    const declaration = handle.resolve();
    if (!declaration || (declaration as { body?: Ast.Node }).body) return false;
    const generic = this.facts.declaredSignature(declaration);
    // The type parameters of what declares it (`TData` of `ColumnHelper<TData>`), not its own: a key of one of those is a
    // key of the data the column is for (`TAccessor extends AccessorFn<TData> | DeepKeys<TData>`, TanStack Table 8).
    const own = new Set<number>(generic.typeParameters ?? []);
    const outer = new Set<number>();
    const collect = (type: Sync.Type | undefined, depth: number): void => {
      if (!type || depth > 6) return;
      if (type.isTypeParameter()) {
        if (!own.has(type.id)) outer.add(type.id);
        else collect(type.getConstraint(), depth + 1);
        return;
      }
      for (const arg of type.getAliasTypeArguments()) collect(arg, depth + 1);
      if (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection) for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) collect(member, depth + 1);
      if (type.isIndexType()) collect(type.getTarget(), depth + 1);
    };
    for (let index = 0; index < call.arguments.length; index++) collect(this.facts.parameterType(generic, index), 0);
    const keyOf = (type: Sync.Type): boolean => !outer.has(type.id) && (type.isIndexType() ||
      (type.isTypeParameter() && !!type.getConstraint() && keyOf(type.getConstraint()!)) || this.keyPosition(type, outer, 0) ||
      (!!(type.flags & this.host.backend.sync.TypeFlags.Union) && (type as Sync.UnionOrIntersectionType).getTypes().some(keyOf)));
    let said = false;
    call.arguments.forEach((argument, index) => {
      if (argument.kind === k.SpreadElement) return;
      if (this.isFunctionLiteral(this.skipOuter(argument)) || this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(argument))).length) {
        said = true;
      } else if (this.skipOuter(argument).kind !== k.ObjectLiteralExpression && keyOf(this.facts.parameterType(generic, index))) {
        // (An object written there is a column's definition, not a key, also where its type is an alias applied to the
        // data's type, `group(column: GroupColumnDef<TFeatures, TData>)`.)
        key(argument);
        said = true;
      } else if (other) {
        // The rest of a column's definition (`{ cell: (info) => info.row.original.text }`): its functions are given the rows
        // too. Written out there (an object or a list, `column.columns([...])`, `column.group({ columns: [...] })`), it says
        // what the column holds, by its declared type, whose members name the keys of the data (`accessorKey`): the
        // method's own type parameter by its constraint, also as the items of a list (`[...TColumns]`,
        // `ReadonlyArray<ColumnDef<TFeatures, TData>>`).
        const bare = (type: Sync.Type): Sync.Type | undefined => type.isTypeParameter() ? own.has(type.id) ? type.getConstraint() : undefined : type;
        const declared = this.facts.parameterType(generic, index);
        const items = this.facts.isList(declared) ? this.listItemTypes(declared) : [];
        const types = (items.length > 0 && items.every((each) => each.isTypeParameter()) ? items.map(bare) : [bare(declared)])
          .filter((each): each is Sync.Type => !!each);
        other(argument, types, this.helperTies(call, types, own));
        const inner = this.skipOuter(argument);
        if (inner.kind === k.ObjectLiteralExpression || inner.kind === k.ArrayLiteralExpression) said = true;
      }
    });
    return said;
  }
}
