/**
 * Parameters that hold schema data in members, a list or a record: the slot each fills, for props typed by a union as
 * well.
 */
import type { CallLike, FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath, isPackagePath } from '../builtins.ts';
import { Provenance } from '../provenance.ts';

export abstract class RecordSlots extends Provenance {
  /** Whether values of an object type, an intersection with one (`Pick<Todo, 'text' | 'author'> & { extra?: number }`), or of one member of a union, may hold schema data in their properties (in `Summaries`). */
  protected abstract typeHolds(type: Sync.Type): boolean;

  /**
   * What values handed to a call can pass on: each value itself, and for a function,
   * what it returns (`pick(fallback, () => todo)`), also when it is held in an object or
   * array literal (`wrap({ make: () => todo })`). Why not, when a function whose code is
   * out of sight may return schema data.
   */
  protected returnSources(nodes: readonly Ast.Node[], depth = 0): Ast.Node[] | string {
    const k = this.kind;
    const out: Ast.Node[] = [];
    for (const node of nodes) {
      const inner = this.skipOuter(node);
      if (inner.kind === k.ObjectLiteralExpression || inner.kind === k.ArrayLiteralExpression || inner.kind === k.SpreadElement) {
        out.push(node);
        if (depth >= 4) continue;
        // The functions it holds, and the object and array literals that may hold more.
        const held = this.heldFunctions(inner);
        this.prefetchTypes(held);
        const functions = held.filter((value) => {
          const expression = this.skipOuter(value);
          return expression.kind === k.ObjectLiteralExpression || expression.kind === k.ArrayLiteralExpression ||
            this.isFnNode(expression) || this.facts.callSignaturesOf(this.typeAt(value)).length > 0;
        });
        const nested = this.returnSources(functions, depth + 1);
        if (typeof nested === 'string') return nested;
        // What the literals themselves hold is already reached through `node`.
        out.push(...nested.filter((source) => !functions.includes(source)));
        continue;
      }
      if (inner.kind === k.MethodDeclaration) {
        out.push(...this.returnsOf(inner as Ast.MethodDeclaration));
        continue;
      }
      const literal = this.isFunctionLiteral(inner);
      const signatures = literal || this.isFieldValue(node) ? [] : this.facts.callSignaturesOf(this.typeAt(node));
      if (!literal && !signatures.length) {
        out.push(node);
        continue;
      }
      const fn = literal ? inner : this.functionFromExpression(node);
      if (fn && fn.getSourceFile().fileName === this.file) {
        out.push(...this.returnsOf(fn));
        continue;
      }
      const returns = signatures.map((signature) => this.checker.getReturnTypeOfSignature(signature));
      if (returns.some((type) => this.facts.carried(type).length || this.typeHolds(type))) {
        return `"${this.text(node)}" is a function whose code the compiler cannot see, and what it returns is passed on here. ` +
          'Pass a function written inline, or one declared in this module';
      }
    }
    return out;
  }

  /**
   * A field whose arguments are all optional, read as a plain property (`query.todos`):
   * its type is the data and a function of the arguments (codegen's `$Field`), and as a
   * value it is the data. Passed on, it is not a function whose code is out of sight.
   */
  private isFieldValue(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(node);
    if (!(type.flags & TypeFlags.Intersection)) return false;
    return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => !this.facts.callSignaturesOf(member).length && this.facts.carried(member).length > 0);
  }

  /** The values an object or array literal holds directly: elements, property values, methods. */
  private heldFunctions(literal: Ast.Node): Ast.Node[] {
    const k = this.kind;
    if (literal.kind === k.ArrayLiteralExpression) return [...(literal as Ast.ArrayLiteralExpression).elements];
    if (literal.kind === k.SpreadElement) return [(literal as Ast.SpreadElement).expression];
    return (literal as Ast.ObjectLiteralExpression).properties.flatMap((property): Ast.Node[] => {
      switch (property.kind) {
        case k.PropertyAssignment:
          return [(property as Ast.PropertyAssignment).initializer];
        case k.ShorthandPropertyAssignment:
          return [(property as Ast.ShorthandPropertyAssignment).name];
        case k.SpreadAssignment:
          return [(property as Ast.SpreadAssignment).expression];
        case k.MethodDeclaration:
          return [property];
        default:
          return [];
      }
    });
  }

  /** A declared type that can only hold data handed in as a type argument: `T`, `T[]`, `T | null`. */
  protected isGenericData(type: Sync.Type, own?: ReadonlySet<number>): boolean {
    const { TypeFlags } = this.host.backend.sync;
    // With `own`, only the signature's own type parameters: one of a generic interface or
    // class (`get(): Row` of `Getter<Row>`) is what the object was made with, not what the call is given.
    if (type.flags & TypeFlags.TypeParameter) return !own || own.has(type.id);
    if (type.flags & TypeFlags.Union) {
      const members = (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
      return members.length > 0 && members.every((member) => this.isGenericData(member, own));
    }
    if (this.facts.isList(type)) {
      return this.listItemTypes(type).every((argument) => this.isGenericData(argument, own));
    }
    if (type.flags & TypeFlags.Conditional) {
      // `Awaited<T>`: what awaiting data handed in gives, as an async function returns it.
      const alias = type.getAliasSymbol();
      const [argument] = type.getAliasTypeArguments() ?? [];
      return alias?.name === 'Awaited' && alias.declarations.every((declaration) => isExternalPath(declaration.path)) &&
        !!argument && this.isGenericData(argument, own);
    }
    return false;
  }

  /** Whether a parameter is declared as one of its function's type parameters (`<T>(t: T)`), read from the syntax alone. */
  protected typeParameterOf(fn: FnNode, parameter: Ast.ParameterDeclaration): boolean {
    const k = this.kind;
    const type = parameter.type;
    if (parameter.dotDotDotToken || !type || type.kind !== k.TypeReference) return false;
    const name = (type as Ast.TypeReferenceNode).typeName;
    if (name.kind !== k.Identifier || (type as Ast.TypeReferenceNode).typeArguments?.length) return false;
    return !!fn.typeParameters?.some((declared) => declared.name.text === (name as Ast.Identifier).text);
  }

  protected calleeText(node: CallLike): string {
    return this.text(this.isCallLike(node) ? node.expression : node.tagName);
  }

  /** Properties of a plain props object type that hold schema data. */
  protected recordSlots(type: Sync.Type, prefetchIndexes = false): { name: string; carried: readonly string[] }[] {
    const { TypeFlags } = this.host.backend.sync;
    // (An object type is its own non-nullable type.)
    const base = type.flags === TypeFlags.Object ? type : this.checker.getNonNullableType(type);
    if (base.flags & TypeFlags.Union) return this.unionRecordSlots(base as Sync.UnionType, prefetchIndexes);
    if (!(base.flags & (TypeFlags.Object | TypeFlags.Intersection))) return [];
    if (this.facts.isList(base) || this.facts.isDefinition(base) || this.facts.isApi(base) || this.facts.isFixture(base)) return [];
    // Props types come from the project; skip the long tail of library types. A mapped type
    // of a library over the project's (`Readonly<Props>`, the props of a class component) is
    // declared in the library and has the project's properties: those are looked at.
    const symbol = base.getSymbol();
    const mapped = base.flags & TypeFlags.Object && (base as Sync.ObjectType).objectFlags & this.host.backend.sync.ObjectFlags.Mapped;
    if (!mapped && symbol && symbol.declarations.some((declaration) => isPackagePath(declaration.path))) return [];
    // typeHolds checks index signatures next if no named property carries data.
    const properties = this.facts.mayHold(prefetchIndexes ? this.facts.recordMembers(base)[0] : this.checker.getPropertiesOfType(base));
    if (!properties.length) return [];
    const types = this.facts.typesOfSymbols(properties);
    const slots: { name: string; carried: readonly string[] }[] = [];
    properties.forEach((property, index) => {
      const carried = this.facts.carried(types[index]!);
      if (carried.length) slots.push({ name: property.name, carried });
    });
    return slots;
  }

  /**
   * Properties of a union of props object types (`{ todo: Todo; kind: 'a' } | { todo: Todo; kind: 'b' }`, also
   * `{ todo: Todo } & (A | B)`, which is one) that hold schema data in the members that have them: one slot each, as for a
   * plain props object, of the schema types of all those members. A member without the property, or with it only null or
   * undefined (`todo?: undefined`), gives it nothing: what is read of it is read of the members that have it. A property
   * that in some member may be data of no schema type (any, unknown, `object`, a type of the project's own, a type
   * parameter) gets no slot: a read of it there would not be followed, so the data passed to it stays an error.
   */
  private unionRecordSlots(union: Sync.UnionType, prefetchIndexes: boolean): { name: string; carried: readonly string[] }[] {
    const { TypeFlags } = this.host.backend.sync;
    const members = union.getTypes();
    if (!members.every((member) => member.flags & (TypeFlags.Object | TypeFlags.Intersection))) return [];
    const byName = new Map<string, Sync.Type[]>();
    for (const member of members) {
      // Each member as a plain props object is (see `recordSlots`): a list, a definition or a library's type is none, nor a
      // function (zustand's `set(partial: T | Partial<T> | ((state: T) => ...))` takes a value or an updater, no props).
      if (this.facts.isList(member) || this.facts.isDefinition(member) || this.facts.isApi(member)) return [];
      if (this.facts.callSignaturesOf(member).length) return [];
      const symbol = member.getSymbol();
      const mapped = member.flags & TypeFlags.Object && (member as Sync.ObjectType).objectFlags & this.host.backend.sync.ObjectFlags.Mapped;
      if (!mapped && symbol && symbol.declarations.some((declaration) => isPackagePath(declaration.path))) return [];
      const properties = this.facts.mayHold(prefetchIndexes ? this.facts.recordMembers(member)[0] : this.checker.getPropertiesOfType(member));
      const types = this.facts.typesOfSymbols(properties);
      properties.forEach((property, index) => {
        const known = byName.get(property.name);
        if (known) known.push(types[index]!);
        else byName.set(property.name, [types[index]!]);
      });
    }
    const slots: { name: string; carried: readonly string[] }[] = [];
    for (const [name, types] of byName) {
      const { carried } = this.memberCarried(types);
      if (carried?.length) slots.push({ name, carried });
    }
    return slots;
  }

  /**
   * The schema types a property of a union of props objects holds, from its type in each member that has it; instead, when
   * in some member it may hold data the compiler cannot follow (see `unionRecordSlots`), that type.
   */
  private memberCarried(types: readonly Sync.Type[]): { carried?: readonly string[]; unfollowed?: Sync.Type } {
    const { TypeFlags } = this.host.backend.sync;
    const plain = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.EnumLike |
      TypeFlags.ESSymbolLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Never;
    const carried = new Set<string>();
    for (const type of types) {
      const parts = type.flags & TypeFlags.Union ? (type as Sync.UnionType).getTypes() : [type];
      for (const part of parts) {
        if (part.flags & plain) continue;
        const names = part.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.NonPrimitive) ? [] : this.facts.carried(part);
        if (!names.length) return { unfollowed: type };
        for (const each of names) carried.add(each);
      }
    }
    return { carried: [...carried].sort() };
  }

  /** The schema types the values of a record type hold (`Record<string, Todo>`, `{ [id: string]: Todo }`), when it has no properties of its own. */
  protected recordValues(type: Sync.Type): readonly string[] | undefined {
    const base = this.facts.nonNullable(type);
    if (!(base.flags & this.host.backend.sync.TypeFlags.Object) || this.facts.isList(base)) return undefined;
    const [properties, indexes] = this.facts.recordMembers(base);
    const held = properties.length ? [] : [...new Set(indexes.flatMap((info) => this.facts.carried(info.valueType)))];
    return held.length ? held : undefined;
  }

  /**
   * Why a property of a union of props objects (`{ item: Todo; kind: 'a' } | { item: object; kind: 'b' }`) gets no fragment,
   * for a message; undefined when the type is no such union or the property gets one.
   */
  protected unionPropWhy(type: Sync.Type, name: string): string | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const base = this.facts.nonNullable(type);
    if (!(base.flags & TypeFlags.Union)) return undefined;
    const members = (base as Sync.UnionType).getTypes();
    if (!members.every((member) => member.flags & (TypeFlags.Object | TypeFlags.Intersection))) return undefined;
    const types = members.flatMap((member) => {
      const property = this.facts.propertyType(member, name);
      return property ? [property] : [];
    });
    if (!types.length) return undefined;
    const { carried, unfollowed } = this.memberCarried(types);
    if (unfollowed) {
      return `"${name}" is typed ${this.checker.typeToString(unfollowed)} in a member of the union ${this.checker.typeToString(type)}, which the ` +
        `compiler cannot follow the data into. Type "${name}" by a schema type (or a list of one, or either with null) in each member of the ` +
        'union that has it, and leave it out of the members that hold none';
    }
    if (carried!.length > 1 && !this.schema.typeConditionFor(carried!)) {
      const [first, second] = carried!;
      return `"${name}" is ${carried!.join(' in one member of the union and ')} in another, and no GraphQL type covers ${carried!.join(' | ')}, so ` +
        `they cannot share a fragment. Give it a name of its own in each member ({ ${name}: ${first}; ... } | { ` +
        `${second![0]!.toLowerCase()}${second!.slice(1)}: ${second}; ... }), and each gets one`;
    }
    return undefined;
  }
}
