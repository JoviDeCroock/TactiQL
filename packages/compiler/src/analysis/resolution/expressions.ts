/**
 * The syntax of an expression, form by form: names, members, calls, choices, casts, awaited and assigned values.
 */
import { type Value } from '../analysis-types.ts';
import { CYCLE, EMPTY, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { ResolvedCalls } from './resolved-calls.ts';

export abstract class Expressions extends ResolvedCalls {
  /** Where the value of a variable, binding element or parameter comes from, with the writes to it after its declaration (in `SettledBindings`). */
  protected abstract resolveDeclaration(declaration: Ast.Node): Value;
  /** What a tagged template evaluates to: what its tag returns, as a call's result (QA13 #7, #8: `tag\`${generic\`${todo}\`}\`` selected only `__typename`): each function the tag may be, given the strings and then each substitution. A tag the compiler cannot follow to its functions returns what it cannot trace (in `ReturnedValues`). */
  protected abstract resolveTagged(node: Ast.TaggedTemplateExpression): Value;

  protected resolveUncached(node: Ast.Node): Value {
    const k = this.kind;
    switch (node.kind) {
      case k.Identifier: {
        const declaration = this.declarationOf(node);
        if (!declaration) return EMPTY;
        // A live query, in this module or another: its data is read through fragments of this module.
        if (this.looksLive(declaration) && this.signalSites().get(keyOf(node))?.live) return this.liveValue(node);
        // A module-level alias of a live query or its signal, of another module.
        const alias = this.signalSites().get(keyOf(node));
        if (alias?.live && alias.path) return alias.path.reduce((value, member) => value.lazy?.get(member)?.() ?? EMPTY, this.liveValue(node));
        if (declaration.getSourceFile().fileName !== this.file) return this.foreignComputedValue(node) ?? EMPTY;
        return this.resolveDeclaration(declaration);
      }
      case k.PropertyAccessExpression: {
        const access = node as Ast.PropertyAccessExpression;
        // A live query or a computed signal of another module, as a member of a namespace import.
        const site = access.name.kind === k.Identifier ? this.signalSites().get(keyOf(access.name)) : undefined;
        if (site) return site.live ? this.liveValue(access.name) : (this.foreignComputedValue(access.name) ?? EMPTY);
        return this.resolveMember(access, access.expression, access.name.text);
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        if (this.facts.direct(this.typeAt(access.expression)).length) {
          const keys = this.keysOf(access.argumentExpression, access);
          return keys ? this.unionValues(keys.map((key) => this.resolveMember(access, access.expression, key))) : EMPTY;
        }
        if (!this.isListValue(access.expression)) {
          // `({ ...todo })[key]`, `holder['todo']`: the member, or each member the key can name.
          const keys = this.keysOf(access.argumentExpression, access, false);
          if (keys) return this.mergeValues(keys.map((key) => this.resolveMember(access, access.expression, key)));
          const base = this.resolve(access.expression);
          if (base.members || base.lazy) {
            // (Beside those written by name, data put in under a key, `by[todo.id] = todo`, also a copy, `{ ...todo, text }`,
            // whose own members are the item's, not the record's.)
            const held = base.targets.length ? this.heldTypenames(this.typeAt(access)) : [];
            return this.mergeValues([
              ...(held.length && this.compatible(base.targets, held).length ? [base] : []),
              ...[...(base.members?.values() ?? [])].map((nodes) => this.union(nodes)),
              ...[...(base.lazy?.values() ?? []), ...(base.computed ?? []).map((member) => member.get)].map((member) => member()),
            ]);
          }
          // Schema data typed so that any key may be read (`(todo as unknown as Record<string, User>)[key]`): what the
          // access is typed to hold is no type of the data, so it is a field of it, but which one the key does not say.
          // (A record of lists, `rec[key]` of `Record<string, Todo[]>`, holds the data's own types: its items.)
          if (base.targets.length && !base.page && !base.feed && base !== CYCLE) {
            const held = this.heldTypenames(this.typeAt(access));
            if (held.length && !this.compatible(base.targets, held).length) {
              return { targets: EMPTY.targets, why: `"${this.text(access)}" reads a property of schema data by "${this.text(access.argumentExpression)}": the key does not name the property the compiler should follow` };
            }
            // The data cast to a type that holds none of it (`(todo as unknown as Record<string, unknown>)[key]`): a field of
            // it, by a key the compiler cannot tell (TACTIQL1013), not the data itself.
            if (!held.length && !this.typeHolds(this.withoutNullish(this.typeAt(access))) && this.castFromData(access.expression)) {
              this.keysOf(access.argumentExpression, access);
              return { targets: EMPTY.targets, why: REPORTED };
            }
          }
        }
        // Indexing into a list keeps reading from the same selection.
        const list = this.resolve(access.expression);
        // (Read while what is put into it is resolved: `rec[key] = [...(rec[key] ?? []), todo]`.)
        if (list.page || list === CYCLE) return list;
        // A feed in a list or tuple (`[feed, remove]`): each element may be it.
        if (list.feed || list.lazy?.has('pages')) return list;
        // An item of a list the function is given (`b[index]` of `b: readonly B[]`): what the caller passes for it.
        if (list.param && !list.targets.length && !list.members && !list.lazy) return { targets: EMPTY.targets, param: list.param };
        return list.targets.length || !list.why ? { targets: list.targets } : { targets: EMPTY.targets, why: list.why, lost: list.lost };
      }
      case k.CallExpression:
        return this.resolveCall(node as Ast.CallExpression);
      case k.TaggedTemplateExpression:
        return this.resolveTagged(node as Ast.TaggedTemplateExpression);
      case k.NewExpression: {
        // A built-in container (`new Map(entries)`, `new Set(list)`) holds what it is given.
        const construct = node as Ast.NewExpression;
        let symbol = this.symbolAt(this.nameNodeOf(construct.expression) ?? construct.expression);
        // (A class imported by name, `new Fuse(rows)`: where it is declared, not the import.)
        if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.facts.aliased(symbol);
        // (A class under another name in a `const`, `const B = Bag`, `const { Bag } = await import('qalib')`: the class it
        // names, as written. Not one of several, `flag ? Bag : Mine`, nor what an annotation says, `const B: typeof Bag = Mine`.)
        symbol = this.namedClass(construct.expression, symbol);
        const declarations = symbol?.declarations ?? [];
        if (!this.outOfSight(declarations)) return EMPTY;
        // A copy of a collection made empty here that nothing is put into or handed on from (`new Map(empty)`): empty too.
        // (What is put into the copy itself is the copy's: see `fillsOf`.)
        const copied = this.isContainer(construct) && construct.arguments?.length === 1 ? this.skipOuter(construct.arguments[0]!) : undefined;
        const held = copied?.kind === k.Identifier ? this.declarationOf(copied) : undefined;
        if (held?.kind === k.VariableDeclaration && held.getSourceFile().fileName === this.file && (held as Ast.VariableDeclaration).name.kind === k.Identifier &&
            (held as Ast.VariableDeclaration).initializer && this.isEmptyContainer(this.skipOuter((held as Ast.VariableDeclaration).initializer!)) &&
            this.fillsOf((held as Ast.VariableDeclaration).name as Ast.Identifier, this.text(copied!), undefined, true) === undefined) return EMPTY;
        return this.libraryResult(construct, undefined);
      }
      case k.AsExpression:
      case k.TypeAssertionExpression: {
        const erased = this.erasure(node);
        if (erased) return { targets: EMPTY.targets, why: erased };
        return this.resolve((node as Ast.AsExpression).expression);
      }
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
      case k.SatisfiesExpression:
      case k.AwaitExpression:
      case k.SpreadElement:
        return this.resolve((node as Ast.ParenthesizedExpression).expression);
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        return this.union([conditional.whenTrue, conditional.whenFalse], true);
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        switch (binary.operatorToken.kind) {
          case k.AmpersandAmpersandToken:
          {
            // `viewer && { viewer }`: an object is never falsy, so the value is the right side (or a missing left one).
            // Of a chain (`arg.on && todo && { todo }`), each operand that may be falsy.
            const falsy = this.falsyOperands(binary.left);
            return falsy.length ? this.union([...falsy, binary.right]) : this.resolve(binary.right);
          }
          case k.QuestionQuestionToken:
          case k.BarBarToken:
          case k.QuestionQuestionEqualsToken:
          case k.BarBarEqualsToken:
          case k.AmpersandAmpersandEqualsToken:
            return this.union([binary.left, binary.right]);
          case k.CommaToken:
          case k.EqualsToken:
            return this.resolve(binary.right);
        }
        return EMPTY;
      }
      case k.ArrayLiteralExpression: {
        const elements = (node as Ast.ArrayLiteralExpression).elements;
        // (A string or a number in it holds no data: `[item.id, item]` is what `item` is.)
        const data = (element: Ast.Node) => element.kind === k.SpreadElement || !this.primitiveType(this.constraintOf(this.typeAt(element)));
        const items = this.union(elements.filter(data));
        // A list of objects the code makes (`[{ open, closed }]`): each item has their members, as for `todos.map((todo) => ({ todo }))`.
        // (An element may be a `const` of this module that holds one and is only placed, `[open, closed]`: see `placedObject`.)
        const made = elements.length > 0 && elements.every((element) => this.skipOuter(element).kind === k.ObjectLiteralExpression || this.placedObject(element));
        if (made && (items.members || items.lazy) && !items.targets.length) return { ...items, page: true };
        // A tuple of what a function is given (`[item, b[index]!]` in `zip<A, B>(a, b)`): one value holds one parameter, so
        // each position is kept as a member of its own, which callers read by position (`([todo, author]) => ...`).
        if (elements.length > 1 && elements.every((element) => element.kind !== k.SpreadElement) &&
            this.checker.isTupleType(this.withoutNullish(this.typeAt(node))) && elements.filter((element) => data(element) && this.resolve(element).param).length > 1) {
          return { targets: items.targets, members: new Map(elements.map((element, index) => [String(index), [element]])) };
        }
        return items;
      }
      case k.ObjectLiteralExpression:
        return this.resolveObjectLiteral(node as Ast.ObjectLiteralExpression);
    }
    return EMPTY;
  }

  /** The operands of `a && b && …` whose value may be the chain's when it is falsy: not those that are never falsy. */
  private falsyOperands(node: Ast.Node): Ast.Node[] {
    const inner = this.skipOuter(node);
    if (inner.kind === this.kind.BinaryExpression && (inner as Ast.BinaryExpression).operatorToken.kind === this.kind.AmpersandAmpersandToken) {
      return [...this.falsyOperands((inner as Ast.BinaryExpression).left), ...this.falsyOperands((inner as Ast.BinaryExpression).right)];
    }
    return this.neverFalsy(node) ? [] : [node];
  }

  /** Whether a value is an object (or function) whenever it is not `null` or `undefined`: then it is never falsy. */
  private neverFalsy(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.withoutNullish(this.typeAt(node));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.length > 0 && members.every((member) => !!(member.flags & (TypeFlags.Object | TypeFlags.NonPrimitive)));
  }

  /**
   * Whether an expression is schema data cast through another type (`todo as unknown as Record<string, unknown>`), or a
   * `const` of this module that holds one: what a key reads of it is a field of the data.
   */
  protected castFromData(expression: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    let node = expression;
    let casts = 0;
    for (;;) {
      if (node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression) node = (node as Ast.ParenthesizedExpression).expression;
      else if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) {
        casts++;
        node = (node as Ast.AsExpression).expression;
      } else break;
    }
    // (Cast once, `todo as Record<string, unknown>`, the data is handed to that type where it is cast: see `sink`.)
    if (casts) return casts > 1 && this.carriedAt(node).length > 0;
    if (node.kind !== k.Identifier || depth > 2) return false;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== this.sourceFile || !this.isConstName((declaration as Ast.VariableDeclaration).name) ||
        (declaration as Ast.VariableDeclaration).type) return false;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    return !!initializer && this.castFromData(initializer, depth + 1);
  }
}
