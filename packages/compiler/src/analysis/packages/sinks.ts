/**
 * What the type of a place can read is selected on the data put there (`sink`): declared fields, an index, a value
 * serialized, a type computed from the data's.
 */
import type { FnNode, Input, ParamPath, Target, Value, Write } from '../analysis-types.ts';
import { EMPTY, WIDE_KEY } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { within } from '../analyze-functions.ts';
import { ITEM_CALLBACKS } from '../builtins.ts';
import { checkBody, type Builtin } from '../generic-effects.ts';
import type { FragmentIR } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { companionPath } from '../../schema/companions.ts';
import { FilledContainers } from './filled-containers.ts';

/** Methods of a list that read it and leave it as it is: a list of keys used only so holds the keys the call wrote. */
const READ_ONLY_LIST_METHODS = new Set([...ITEM_CALLBACKS, 'includes', 'indexOf', 'lastIndexOf', 'join', 'slice', 'at', 'concat', 'entries', 'keys', 'values', 'toSorted', 'toReversed']);

export abstract class Sinks extends FilledContainers {
  /** The literal a `const` of another module of the project holds, when it is a list or an object written out there (`export const columns: Column<Todo>[] = [{ cell: ... }]`) that neither that module nor this one adds to: a registry of functions, followed like one written in this module (in `PickedValues`). */
  protected abstract importedRegistry(declaration: Ast.Node): Ast.Node | undefined;

  /** Whether a node is a call, with no arguments, of a parameter of `fn` that it never assigns (`make()`). */
  protected calledParameter(node: Ast.Node, fn: FnNode): boolean {
    const call = this.skipOuter(node);
    return call.kind === this.kind.CallExpression && !(call as Ast.CallExpression).arguments.length &&
      this.unwrittenParameter(fn, (call as Ast.CallExpression).expression) !== undefined;
  }

  /** The index of a parameter of `owner` that `node` names, when `owner` never assigns it: a key or a callback it is given. */
  protected unwrittenParameter(owner: FnNode, node: Ast.Node, rest = false): number | undefined {
    const name = this.skipOuter(node);
    if (name.kind !== this.kind.Identifier) return undefined;
    const declaration = this.declarationOf(name);
    const index = owner.parameters.findIndex((parameter) => same(parameter, declaration));
    const parameter = owner.parameters[index];
    if (!parameter || (!rest && parameter.dotDotDotToken) || parameter.name.kind !== this.kind.Identifier) return undefined;
    const writes: Write[] = [];
    for (const use of this.usesOf(parameter.name as Ast.Identifier)) this.classifyWrite(use, writes);
    return writes.length ? undefined : index;
  }

  /**
   * The names a key can be that a function the call passes returns (`readVia(todo, 'done', () => 'text')` for `item[other()]`):
   * what each of its returns can be by type. Undefined when the argument is no function written there or a return is no key.
   */
  protected returnedKeyNames(arg: Ast.Node | undefined): string[] | undefined {
    const fn = arg && this.skipOuter(arg);
    if (!fn || !this.isFunctionLiteral(fn)) return undefined;
    const returns = this.returnsOf(fn);
    const names: string[] = [];
    for (const returned of returns) {
      const each = this.computedNames(returned);
      if (!each) return undefined;
      names.push(...each);
    }
    return names.length ? [...new Set(names)] : undefined;
  }

  /**
   * What a call of a generic function of the project returns where its summary loses the data (`groupBy(todos, key)`
   * returning a `Record` it fills, `keyBy`): when its body confirms that each value it returns is an item it was given, a
   * list or a container of them that it made and put nothing else into (see `checkBody`), the result holds the items of
   * what the call passes there, and nothing else. Undefined when any use of the data in the body is not accounted for, or a
   * value it returns is not one of those.
   */
  protected heldResult(call: Ast.CallExpression, fn: FnNode): Value | undefined {
    if (!fn.body || call.arguments.some((arg) => arg.kind === this.kind.SpreadElement)) return undefined;
    const transfers: Ast.Node[] = [];
    const targets: Target[] = [];
    for (const [index, arg] of call.arguments.entries()) {
      const flow = this.genericFlow(fn, index);
      if (!flow || !this.carriedAt(arg).length) continue;
      const effects = fn.getSourceFile().fileName === this.file ? this.genericEffects(fn, index, flow.items, 0) : this.host.genericEffectsFor(fn, index, flow.items, 0);
      if (!effects || effects.unresolved.length) return undefined;
      if (!effects.transfers.length) continue;
      transfers.push(...effects.transfers);
      for (const target of this.resolve(arg).targets) if (!targets.includes(target)) targets.push(target);
      // Other parameters it puts beside the data: what this call passes there is in the result too.
      for (const source of effects.sources) {
        const other = call.arguments[source];
        if (!other) continue;
        const value = this.resolve(other);
        if (!value.targets.length && (this.carriedAt(other).length || this.typeHolds(this.typeAt(other)))) return undefined;
        for (const target of value.targets) if (!targets.includes(target)) targets.push(target);
      }
    }
    if (!targets.length) return undefined;
    const returns = this.returnsOf(fn);
    if (!returns.length || !returns.every((returned) => transfers.some((transfer) => same(this.skipOuter(transfer), this.skipOuter(returned))) ||
        this.primitiveOnly(returned) || this.isEmptyLiteral(this.skipOuter(returned)))) return undefined;
    return { targets };
  }

  /**
   * The built-in a call runs, on evidence from the standard library's declarations: a method by its name with its
   * receiver (`items.map`), a function by its name (`String`, `Array.from`, `new Map`). Undefined for any other call.
   */
  protected builtinCalled(call: Ast.CallExpression | Ast.NewExpression): Builtin | undefined {
    const target = this.calleeTarget(call.expression);
    if (!target?.symbol || !this.libraryDeclarations(target.symbol.declarations)) return undefined;
    if (!target.receiver) return { name: target.text };
    const owner = target.receiver.kind === this.kind.Identifier ? (target.receiver as Ast.Identifier).text : undefined;
    const global = owner && this.symbolAt(target.receiver);
    if (owner && global && this.libraryDeclarations(global.declarations) && /^[A-Z]/.test(owner)) return { name: `${owner}.${target.text}` };
    return { name: target.text, receiver: target.receiver };
  }

  /**
   * A helper reading a parameter by key (`cell<T, K extends keyof T>(row: T, key: K)`):
   * select its scalar fields at the call where the keys are known. Check every use before
   * replacing the normal structural sink, including when the row or key is handed on.
   */
  protected selectIndexedParameter(input: Input, call: Ast.CallExpression, fn: FnNode): boolean {
    const k = this.kind;
    const parameter = fn.parameters[input.index];
    if (parameter?.name.kind !== k.Identifier || parameter.dotDotDotToken) return false;
    const uses = this.usesOf(parameter.name as Ast.Identifier);
    const accesses = uses.map((use) => {
      let receiver = use;
      while (receiver.parent && this.isWrapper(receiver.parent)) receiver = receiver.parent;
      const member = receiver.parent;
      if (member?.kind !== k.ElementAccessExpression && member?.kind !== k.PropertyAccessExpression) return undefined;
      const access = member as Ast.ElementAccessExpression | Ast.PropertyAccessExpression;
      return same(access.expression, receiver) ? access : undefined;
    });
    if (!accesses.some((access) => access?.kind === k.ElementAccessExpression)) {
      // A helper with a keyof parameter can also forward or alias the row before indexing it.
      // Its declared key identifies the data, but cannot prove what a second helper does with it.
      const { TypeFlags } = this.host.backend.sync;
      const row = this.typeAt(parameter);
      if (!accesses.includes(undefined) || !(row.flags & TypeFlags.TypeParameter) || !fn.parameters.some((other) => {
        const type = this.typeAt(other);
        const key = type.flags & TypeFlags.TypeParameter ? this.checker.getConstraintOfTypeParameter(type as Sync.TypeParameter) : type;
        return key && key.flags & TypeFlags.Index && (key as Sync.IndexType).getTarget().id === row.id;
      })) return false;
    }
    const targets = this.resolve(input.expression).targets;
    if (!targets.length) return false;
    const typenames = this.facts.direct(this.typeAt(input.expression));
    const names = new Set<string>();
    // A key that can name many fields (TACTIQL1343): said at the call, beside what is selected, which does not change.
    let wide: { key: Ast.Node; fields: readonly string[] } | undefined;
    for (const access of accesses) {
      if (!access) {
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${this.text(call.expression)}" takes a field key and uses the whole object where the compiler cannot follow its indexed reads. Read the field directly in the helper, or pass an object with the fields it needs.`,
          { recipe: 'type-with-fields' });
        return true;
      }
      if (access.kind === k.PropertyAccessExpression) {
        names.add((access as Ast.PropertyAccessExpression).name.text);
        continue;
      }
      const key = (access as Ast.ElementAccessExpression).argumentExpression;
      let fields = this.computedNames(key);
      if (!fields && this.skipOuter(key).kind === k.Identifier) {
        const binding = this.declarationOf(this.skipOuter(key));
        const index = fn.parameters.findIndex((other) => same(other, binding));
        const slot = fn.parameters[index];
        if (slot?.name.kind === k.Identifier && !slot.dotDotDotToken && !slot.initializer && !call.arguments.some((arg) => arg.kind === k.SpreadElement)) {
          const writes: Write[] = [];
          for (const use of this.usesOf(slot.name as Ast.Identifier)) this.classifyWrite(use, writes);
          const arg = call.arguments[index];
          if (!writes.length && arg) fields = this.computedNames(arg);
          if (arg && fields && this.literalKey(arg) === undefined && fields.filter((field) => field !== '__typename').length > WIDE_KEY) wide ??= { key: arg, fields };
        }
      }
      // `keys.map((key) => [key, row[key]])` with `keys` a parameter: each key of the list this call passes.
      if (!fields) fields = this.eachKeyOf(key, fn, call)?.slice();
      // `prop(key)` returning `(x) => x[key]`: what the calls of the function around it pass for `key`.
      if (!fields) fields = this.keyFromAround(key, fn)?.slice();
      // `item[other()]` with `other` a parameter: what the function this call passes for it returns.
      const inner = this.skipOuter(key);
      if (!fields && inner.kind === k.CallExpression && !(inner as Ast.CallExpression).arguments.length && !call.arguments.some((arg) => arg.kind === k.SpreadElement)) {
        const index = this.unwrittenParameter(fn, (inner as Ast.CallExpression).expression);
        if (index !== undefined) fields = this.returnedKeyNames(call.arguments[index]);
      }
      if (!fields) {
        this.reportUnboundKey(key, fn, this.text(call.expression), input.expression);
        return true;
      }
      for (const field of fields) names.add(field);
    }
    for (const name of names) {
      if (name !== '__typename' && typenames.some((type) => {
        const field = this.schema.field(type, name);
        return !field || field.args.length > 0 || this.schema.compositeFieldType(field);
      })) {
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${this.text(call.expression)}" reads "${name}" by key. Pass a scalar field that takes no arguments, or read the field and the data it needs before passing it.`,
          { recipe: 'type-with-fields' });
        return true;
      }
      this.selectField(targets, typenames, name, input.expression);
    }
    if (wide) {
      const fields = wide.fields.filter((field) => field !== '__typename');
      const examples = this.schema.keyExamples(typenames, fields);
      this.report('warning', codes.wideKey, call,
        `"${this.text(call)}" can read ${fields.length} fields of ${typenames.join(' or ')} by "${this.text(wide.key)}" (${fields.join(', ')}), so each is selected wherever ` +
        `this is read. Type the key as the names of the fields it reads (for example ${(examples.length ? examples
          : fields.filter((field) => typenames.every((type) => !this.schema.field(type, field)?.args.length))).slice(0, 3).map((field) => `'${field}'`).join(' | ')}), or read each field by name.`,
        { recipe: 'narrow-key' });
    }
    return true;
  }

  /**
   * The keys a name stands for that a list of keys hands out one at a time: the item an item callback of the list takes
   * first (`keys.map((key) => row[key])`) or a `for...of` loop over it declares (`for (const key of keys) out[key] =
   * row[key]`), the list a parameter of `fn` it never assigns: each key the call gives there (see `listedKeys`).
   */
  protected eachKeyOf(key: Ast.Node, fn: FnNode, call: Ast.CallExpression): readonly string[] | undefined {
    const each = this.keyItemOf(key, fn);
    const index = each && !each.written ? this.unwrittenParameter(fn, each.list, true) : undefined;
    return index === undefined ? undefined : this.listedKeys(call, fn, index);
  }

  /**
   * The list a name in `fn` is each item of: the receiver of the item callback that takes it first (`keys.map((key) =>
   * ...)`), or what the `for...of` loop that declares it goes over; with the first place the name is assigned, if any.
   */
  private keyItemOf(key: Ast.Node, fn: FnNode): { list: Ast.Node; item: Ast.Identifier; written?: Ast.Node } | undefined {
    const k = this.kind;
    const name = this.skipOuter(key);
    if (name.kind !== k.Identifier) return undefined;
    const text = (name as Ast.Identifier).text;
    // (The nearest function or loop around it that declares that name, by the uses of its name.)
    for (let up: Ast.Node | undefined = name.parent; up && !same(up, fn); up = up.parent) {
      let declared: Ast.Node | undefined;
      let list: Ast.Node | undefined;
      if (up.kind === k.ArrowFunction || up.kind === k.FunctionExpression) {
        declared = (up as FnNode).parameters[0]?.name;
        const outer = up.parent;
        const builtin = outer?.kind === k.CallExpression && (outer as Ast.CallExpression).arguments[0] === up ? this.builtinCalled(outer as Ast.CallExpression) : undefined;
        if (builtin?.receiver && ITEM_CALLBACKS.has(builtin.name)) list = builtin.receiver;
      } else if (up.kind === k.ForOfStatement) {
        const initializer = (up as Ast.ForOfStatement).initializer;
        declared = initializer.kind === k.VariableDeclarationList ? (initializer as Ast.VariableDeclarationList).declarations[0]?.name : undefined;
        list = (up as Ast.ForOfStatement).expression;
      } else continue;
      if (declared?.kind !== k.Identifier || (declared as Ast.Identifier).text !== text) continue;
      const uses = this.usesOf(declared as Ast.Identifier);
      if (!list || !uses.some((use) => same(use, name))) return undefined;
      const writes: Write[] = [];
      const written = uses.find((use) => (this.classifyWrite(use, writes), writes.length > 0));
      return { list, item: declared as Ast.Identifier, ...(written ? { written } : {}) };
    }
    return undefined;
  }

  /**
   * The keys a call gives a parameter that is a list of keys: each argument from there on, for a rest parameter
   * (`pick(xs, 'text', 'done')`), or the literal items of the list it passes (`pick(row, ['text', 'done'])`), or the
   * names its items' type can be. Undefined where the function may change the list (see `keyListChange`).
   */
  protected listedKeys(call: Ast.CallExpression, fn: FnNode, index: number): readonly string[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    if (this.keyListChange(fn, index)) return undefined;
    const literals = (type: Sync.Type): string[] | undefined => {
      const names: string[] = [];
      for (const member of type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]) {
        if (member.flags & TypeFlags.StringLiteral) names.push((member as Sync.StringLiteralType).value);
        else if (member.flags & TypeFlags.NumberLiteral) names.push(String((member as Sync.NumberLiteralType).value));
        else return undefined;
      }
      return names;
    };
    if (fn.parameters[index]?.dotDotDotToken) {
      const names: string[] = [];
      for (const given of call.arguments.slice(index)) {
        const each = given.kind === this.kind.SpreadElement ? undefined : this.computedNames(given);
        if (!each) return undefined;
        names.push(...each);
      }
      return names;
    }
    const given = call.arguments[index];
    if (!given || given.kind === this.kind.SpreadElement) return undefined;
    const literal = this.skipOuter(given);
    if (literal.kind === this.kind.ArrayLiteralExpression) {
      const names: string[] = [];
      for (const element of (literal as Ast.ArrayLiteralExpression).elements) {
        const each = element.kind === this.kind.SpreadElement ? undefined : this.computedNames(element);
        if (!each) return undefined;
        names.push(...each);
      }
      return names;
    }
    const items = this.listItemTypes(this.withoutNullish(this.typeAt(this.skipOuter(given))));
    return items.length === 1 ? literals(items[0]!) : undefined;
  }

  /**
   * The first use of the list of keys `fn` takes at parameter `index` that may change what it holds: anything but a
   * `for...of` loop over it, its length, a copy of it, or a built-in method that only reads it (`keys.map(...)`). A
   * list the body adds to (`keys.push(extra)`) or hands on holds other keys than the call wrote. Undefined where none may.
   */
  protected keyListChange(fn: FnNode, index: number, depth = 0): Ast.Node | undefined {
    const k = this.kind;
    const parameter = fn.parameters[index];
    if (parameter?.name.kind !== k.Identifier) return parameter;
    for (const use of this.usesOf(parameter.name as Ast.Identifier)) {
      let at: Ast.Node = use;
      while (at.parent && this.isWrapper(at.parent)) at = at.parent;
      const parent = at.parent;
      if (parent?.kind === k.ForOfStatement && (parent as Ast.ForOfStatement).expression === at) continue;
      if (parent?.kind === k.SpreadElement) continue;
      if (parent?.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).expression === at) {
        const name = (parent as Ast.PropertyAccessExpression).name.text;
        if (name === 'length') continue;
        const call = parent.parent;
        const builtin = call?.kind === k.CallExpression && (call as Ast.CallExpression).expression === parent ? this.builtinCalled(call as Ast.CallExpression) : undefined;
        if (builtin?.name === name && READ_ONLY_LIST_METHODS.has(name)) continue;
        if (builtin) return call;
      }
      // Handed on to a function of the project that leaves it as it is (`pluck(xs, keys)`).
      if (parent?.kind === k.CallExpression && (parent as Ast.CallExpression).expression !== at && depth < 4) {
        const call = parent as Ast.CallExpression;
        const at2 = call.arguments.indexOf(at as Ast.Expression);
        const callee = call.arguments.slice(0, at2 + 1).every((arg) => arg.kind !== k.SpreadElement) ? this.onlyFunctionCalled(call) : undefined;
        if (callee && callee.parameters[at2] && !callee.parameters[at2]!.dotDotDotToken && !this.keyListChange(callee, at2, depth + 1)) continue;
        return call;
      }
      return parent && this.isAssignment(parent) ? parent : at;
    }
    return undefined;
  }

  /**
   * Why a generic function's read by `key` is not followed, where `key` is each item of a list (see `keyItemOf`): the
   * item is assigned, the list is no list of keys the call gives, or the function may change it. Undefined for any other key.
   */
  protected unfollowedKeyItem(key: Ast.Node, fn: FnNode): string | undefined {
    const each = within(key, fn) ? this.keyItemOf(key, fn) : undefined;
    if (!each) return undefined;
    const where = (node: Ast.Node) => `"${this.shortText(node)}", ${node.getSourceFile().fileName === this.file ? `line ${this.lineOf(node)}` : this.host.position(node)}`;
    if (each.written) return `it assigns "${each.item.text}" another key (${where(each.written.parent ?? each.written)})`;
    const index = this.unwrittenParameter(fn, each.list, true);
    if (index === undefined) return `"${each.item.text}" is each item of "${this.shortText(each.list)}", which is no list of keys the call gives`;
    const changed = this.keyListChange(fn, index);
    if (changed) return `the list of keys it is given may hold other keys than the call wrote by the time it is read (${where(changed)})`;
    return undefined;
  }

  /** TACTIQL1013 at the data a generic function reads by `key`, a key the compiler cannot tie to what the call gives. */
  protected reportUnboundKey(key: Ast.Node | undefined, fn: FnNode, callee: string, data: Ast.Node): void {
    const why = key && this.unfollowedKeyItem(key, fn);
    this.report('error', codes.computedKey, data, why
      ? `Cannot tell which fields "${callee}" reads on "${this.text(data)}": ${why}. Read it by each key of a list parameter the function leaves as the call ` +
        'wrote it (for (const key of keys) or keys.map((key) => ...)), or pass an object with the fields it needs.'
      : `Cannot tell which field "${callee}" reads on "${this.text(data)}". Pass a literal field name or a union of field names, or pass an object with the fields it needs.`,
    { recipe: 'type-key' });
  }

  /** Whether an expression is written in the fixture given to the testing module's `mockClient()` or `defineFixture()`. */
  private inFixture(expression: Ast.Node): boolean {
    if (!/\b(mockClient|defineFixture)\b/.test(this.sourceFile.text)) return false;
    const k = this.kind;
    const within = new Set<Ast.SyntaxKind>([k.PropertyAssignment, k.ShorthandPropertyAssignment, k.SpreadAssignment, k.ObjectLiteralExpression, k.ArrayLiteralExpression, k.SpreadElement,
      k.ConditionalExpression, k.ArrowFunction, k.ParenthesizedExpression, k.AsExpression, k.SatisfiesExpression]);
    let at = expression;
    while (at.parent && within.has(at.parent.kind)) at = at.parent;
    const call = at.parent?.kind === k.CallExpression ? at.parent as Ast.CallExpression : undefined;
    if (!call || !same(call.arguments[0], at)) return false;
    const symbol = this.calleeTarget(call.expression)?.symbol;
    const path = companionPath(this.host.generatedPath, 'testing');
    return !!symbol && (symbol.name === 'mockClient' || symbol.name === 'defineFixture') && symbol.declarations.some((declaration) => declaration.path === path);
  }

  /**
   * `expression` is handed to a place typed `expected` that the compiler cannot see
   * into. What that place can read must be selected: nothing when it is typed loosely
   * (`unknown`, a type parameter, `{}`), the properties of a structural type, and it
   * is an error when the type is schema data, since its reads are out of sight.
   * `unseen` undefined means the place is in sight: parts typed as schema data stay
   * traced where they are read, so they need nothing here.
   */
  protected sink(expression: Ast.Node, expected: Sync.Type, unseen: string | undefined): void {
    // The list `insert.into` names is rewritten to where the runtime finds it: not handed on.
    if (this.notReads.has(keyOf(this.skipOuter(expression)))) return;
    // What a test puts in a fixture (`mockClient({ query: { todos } })`, `defineFixture(...)`) is answered, not read.
    if (this.inFixture(expression)) return;
    // `mockLive(feed, pages)` of @tactiql/runtime/testing reads nothing of the live query or live feed it sets.
    const call = expression.parent;
    if (call?.kind === this.kind.CallExpression && same((call as Ast.CallExpression).arguments[0], expression) && this.isMock(call as Ast.CallExpression, 'mockLive')) return;
    // (`object | null` is as loose as `object`.)
    const bare = this.withoutNull(expected);
    const container = this.looseContainer(bare);
    const { TypeFlags: Flags } = this.host.backend.sync;
    const object = !!(this.constraintOf(bare).flags & Flags.NonPrimitive);
    if (this.isLoose(expected) || container || object) {
      // `JSON.stringify(todos)`, `Response.json(data)`: whatever the place reads, it reads
      // all of it. Remembered, to warn when nothing selects a field of it (see `checkSerialized`). `object` says as
      // little of what is read as `unknown` does, and so does a Map or Set of them (`Map<string, unknown>`).
      const { TypeFlags } = this.host.backend.sync;
      const made = this.skipOuter(expression);
      if (container && made.kind === this.kind.NewExpression && this.isContainer(made)) {
        // `holder.map = new Map([[todo.id, todo]])`: what it is made with is put in a place typed so.
        const slot = this.facts.typeArguments(bare)[/Map$/.test(bare.getSymbol()?.name ?? '') ? 1 : 0]!;
        for (const value of this.valuesMadeWith(made as Ast.NewExpression)) {
          this.putLoosely.add(keyOf(value));
          this.sink(value, slot, unseen);
        }
      } else if (unseen !== undefined && (container || object || this.constraintOf(expected).flags & (TypeFlags.Any | TypeFlags.Unknown))) {
        this.serializedIn(expression, 0);
      }
      return;
    }
    // A list of anything (`useEffect(..., [feed])`'s dependencies) reads only identities; a list of `any` in sight
    // (`const steps: readonly any[] = todo.steps`) is read untyped (TACTIQL1160).
    if (this.isLooseList(expected)) {
      if (unseen === undefined && this.anyStands(expected, this.typeAt(expression)) && this.carriedAt(expression).length && !this.anyQuietPlace(expression)) this.anyInside(expression);
      return;
    }
    if (this.carriedAt(expression).length) {
      const value = this.resolve(expression);
      if (!value.targets.length) {
        // A feed handed on in sight (`useMemo(() => ({ feed, filter }), [feed])`): what is read of its pages is
        // traced where it is read, through the value that holds it.
        if (unseen === undefined && (value.feed || this.isFeedType(this.typeAt(expression)))) return;
        // Made here, not fetched (column definitions typed `Column<Todo>[]`, a fixture): nothing to select.
        if (!value.why && this.madeHere(expression)) return;
        const inner = this.skipOuter(expression);
        const declaration = inner.kind === this.kind.Identifier ? this.declarationOf(inner) : undefined;
        if (!value.why && declaration && this.importedRegistry(declaration)) {
          const callee = this.calleeTextOf(expression);
          this.report('error', codes.callbackUnbound, expression,
            `"${this.text(expression)}" is a list of another module handed to "${callee}": what the functions in its items read where ` +
            `"${callee}" calls them with schema data is not followed from here. Call the functions of its items here, where the data is ` +
            `(${this.text(expression)}.map((item) => ...)), or write the list in this module.`, { recipe: 'call-items-here' });
          return;
        }
        this.untraceable(expression, value.why);
        return;
      }
      this.selectExpected(value.targets, expected, expression, unseen, 0);
      return;
    }
    if (!this.mayHoldSchema(expression) && !this.libraryHolds(expression)) return;
    const value = this.resolve(expression);
    this.sinkValue(value, expected, expression, unseen);
  }

  /** Schema data in a value handed whole to a place typed `any` or `unknown`, with where it reads from. */
  protected serializedIn(expression: Ast.Node, depth: number): void {
    if (depth > 3 || (!this.carriedAt(expression).length && !this.mayHoldSchema(expression))) return;
    const value = this.resolve(expression);
    if (value.targets.length) this.serialized.push({ expression, targets: value.targets });
    for (const nodes of value.members?.values() ?? []) for (const node of nodes) this.serializedIn(node, depth + 1);
  }

  /**
   * Data handed whole to `JSON.stringify`, `Response.json`, `postMessage` and the like
   * reads no field: what it holds is what other code happens to read. Warned about when
   * this module selects nothing on it (no field, no fragment spread), so a debugging
   * `console.log(todo)` of data that is read elsewhere stays quiet.
   */
  protected checkSerialized(): void {
    for (const { expression, targets, keyed } of this.serialized) {
      if (this.placeOptions.has(keyOf(this.skipOuter(expression)))) continue;
      // (Put into a loose Map or Set, its key fields read for the key: `cache.set(todo.id, todo)` reads no more than `cache.set(todo)`.)
      const keys = this.putLoosely.has(keyOf(expression));
      const empty = targets.every((target) => !target.set.spreads.size && !target.set.inline.size &&
        [...target.set.fields.keys()].every((field) => field === '__typename' || (keys && this.host.identityOf(target.set.type).includes(field))));
      if (!empty && !keyed) continue;
      const call = this.callAround(expression);
      // Put into a container typed loosely whose read of a field is an error already (`(byId.get(id) as { text: string }).text`,
      // TACTIQL1001): one cause, said there.
      const into = keys && call?.kind === this.kind.CallExpression ? this.skipOuter(call.expression) : undefined;
      if (into?.kind === this.kind.PropertyAccessExpression && this.looselyReported(this.shortText((into as Ast.PropertyAccessExpression).expression))) continue;
      // `Object.is(todo, last)` compares.
      if (call && this.text(this.skipOuter(call.expression)) === 'Object.is') {
        const is = this.checker.getSymbolAtLocation((this.skipOuter(call.expression) as Ast.PropertyAccessExpression).name);
        if (is && this.libraryType(is)) continue;
      }
      // A type guard or assertion (`asserts x is User`) looks at the value, it does not copy it.
      const declaration = call && !this.checker.isUnknownSignature(this.signatureOf(call)) ? this.signatureOf(call).declaration?.resolve() : undefined;
      if ((declaration as { type?: Ast.Node } | undefined)?.type?.kind === this.kind.TypePredicate) continue;
      // An error already says this data is lost there (a cast of what comes back).
      const start = (call ?? expression).getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= start && diagnostic.end >= (call ?? expression).end)) continue;
      // Or one about the value itself (a page's query root handed on, TACTIQL1062), or about a value holding it, handed whole
      // to a function that reads every field (`Response.json({ todo })`, TACTIQL1351).
      const own = expression.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' &&
        ((diagnostic.start >= own && diagnostic.end <= expression.end) || (diagnostic.code === codes.wholeRead && diagnostic.start <= own && diagnostic.end >= expression.end)))) continue;
      // A read by a key that can name several fields (`String(todo[column.key as keyof Todo])`) is TACTIQL1343's, there: its fix,
      // the key typed as the fields it reads, is this one's too (none of them then an object to serialize).
      if (this.diagnostics.some((diagnostic) => diagnostic.code === codes.wideKey && diagnostic.start === own && diagnostic.end === expression.end)) continue;
      const name = this.text(expression);
      // Which fields are meant the compiler cannot see: the fix holds `unseenFields`, not a field of the type.
      const field = this.unseenFields()[0]!;
      const list = this.facts.isList(this.checker.getNonNullableType(this.typeAt(expression)));
      const operand = this.isPlainOperand(expression) ? name : `(${name})`;
      // A Map or Set of them (`holder.map = new Map([[todo.id, todo]])`): made again of what is meant.
      const made = this.checker.getNonNullableType(this.typeAt(expression)).getSymbol()?.name;
      // Data that may be null (`startQuery().todo(...)`): the fields of it when it is there, as it is when not.
      const valueType = this.typeAt(expression);
      const sync = this.host.backend.sync;
      const nullable = this.isPlainOperand(expression) && (valueType.flags & sync.TypeFlags.Union) !== 0 &&
        (valueType as Sync.UnionOrIntersectionType).getTypes().some((member) => !!(member.flags & (sync.TypeFlags.Null | sync.TypeFlags.Undefined)));
      const container = made === 'Map' ? `new Map([...${operand}].map(([key, item]) => [key, { ${field}: item.${field} }]))`
        : made === 'Set' ? `new Set([...${operand}].map((item) => ({ ${field}: item.${field} })))` : undefined;
      const fix = container ? (nullable ? `${operand} && ${container}` : container)
        : list ? `${operand}${nullable ? '?' : ''}.map((item) => ({ ${field}: item.${field} }))`
        : nullable ? `${operand} && { ${field}: ${operand}.${field} }` : `{ ${field}: ${operand}.${field} }`;
      // A definition's data has readers elsewhere, whose fields its one operation fetches too.
      const shared = targets.map((target) => this.definitionConsumers.has(target.root as FragmentIR) ? this.consumers.get(target.root as FragmentIR) : undefined).find(Boolean);
      const callee = this.calleeTextOf(expression);
      // A value taken by a key that can name object fields (`const { [k]: value } = comment`, TACTIQL1343 at the binding):
      // the fix is that key typed as the fields it reads, so that the value is never an object.
      const binding = expression.kind === this.kind.Identifier ? this.declarationOf(expression) : undefined;
      const narrowed = binding?.kind === this.kind.BindingElement ? this.narrowedKeys.get(keyOf(binding)) : undefined;
      if (narrowed && !keyed) {
        this.report('warning', codes.serializedData, expression,
          `Nothing is read from "${name}", so only its key fields are fetched: code that serializes or copies it (${callee}) reads no field the compiler ` +
            `can see. "${name}" is taken by "${narrowed.key}", which can name object fields (TACTIQL1343, line ${narrowed.line}): type "${narrowed.key}" as the ` +
            `names of the fields it reads (for example ${narrowed.narrow}), so that "${name}" is never an object.`,
          { recipe: 'send-fields' });
        continue;
      }
      if (keyed) {
        this.report('error', codes.computedKey, expression,
          `"${name}" is passed where any key can be read, so the compiler cannot tell which fields to fetch. Pass an object with the fields it needs, such as ${fix}.${this.unseenNote(fix)}`,
          { recipe: 'read-by-name' });
        continue;
      }
      const what = shared
        ? `Nothing here reads a field of "${name}", and code that serializes or copies it (${callee}) reads none the compiler can see: ` +
          `what is sent depends on what the other readers of the definition "${shared}" read (only its key fields when none reads one).`
        : `Nothing is read from "${name}", so only its key fields are fetched: code that serializes or copies it (${callee}) ` +
          'reads no field the compiler can see.';
      this.report('warning', codes.serializedData, expression, `${what} Send the fields you mean, ${fix}, or pass it where it is typed with the fields it needs.${this.unseenNote(fix, 'you mean')}`,
        { recipe: 'send-fields' });
    }
  }

  /** The call an argument is passed to. */
  protected callAround(expression: Ast.Node): Ast.CallExpression | Ast.NewExpression | undefined {
    for (let node = expression.parent; node; node = node.parent) {
      if (node.kind === this.kind.CallExpression || node.kind === this.kind.NewExpression) return node as Ast.CallExpression;
      if (this.isFunctionBoundary(node)) return undefined;
    }
    return undefined;
  }

  /** Whether `.x` can be written after an expression as it is: a name, a member, a call, a list written out, an expression in parentheses. */
  protected isPlainOperand(expression: Ast.Node): boolean {
    const k = this.kind;
    return [k.Identifier, k.PropertyAccessExpression, k.ElementAccessExpression, k.CallExpression, k.ParenthesizedExpression,
      k.NonNullExpression, k.ThisKeyword, k.ArrayLiteralExpression].includes(expression.kind);
  }

  /** The callee of the call an argument is passed to, for messages. */
  protected calleeTextOf(expression: Ast.Node): string {
    const call = this.callAround(expression);
    if (call) return this.text(call.expression);
    // A prop: the component it is passed to.
    for (let node = expression.parent; node && !this.isFunctionBoundary(node); node = node.parent) {
      if (node.kind === this.kind.JsxAttributes) return `<${this.text((node.parent as Ast.JsxOpeningElement).tagName)}>`;
    }
    return 'a library';
  }

  /** `sink` for an already resolved value: schema data, an object literal or a props object. */
  /**
   * Whether a type of some of a schema type's fields (`Omit<Todo, 'note'>`, or a list of them) has a member that is a whole
   * schema object or a list of them (`author: User`), whose reads that type does not say.
   */
  protected projectionHoldsWhole(expected: Sync.Type, depth = 0): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.withoutNullish(this.constraintOf(expected));
    if (depth > 2) return false;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.projectionHoldsWhole(member, depth + 1));
    if (this.facts.isList(type)) return this.listItemTypes(type).some((item) => this.projectionHoldsWhole(item, depth + 1));
    if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.direct(type).length) return false;
    const properties = this.facts.mayHold(this.checker.getPropertiesOfType(type));
    if (!properties.length || !this.projectedFrom(properties)) return false;
    return this.facts.typesOfSymbols(properties).some((member) => {
      const held = this.withoutNullish(member!);
      const items = this.facts.isList(held) ? this.listItemTypes(held) : [held];
      return items.some((item) => this.facts.direct(this.withoutNullish(item)).length === 1);
    });
  }

  /** Such data where an object or a list written in the call holds it (`useReactTable({ data: [todo] })`): the first of it. */
  protected untracedProjectionIn(expression: Ast.Node, depth: number): Ast.Node | undefined {
    const k = this.kind;
    const plain = this.skipOuter(expression);
    if (depth < 4 && plain.kind === k.ObjectLiteralExpression) {
      for (const property of (plain as Ast.ObjectLiteralExpression).properties) {
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
            : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined;
        const found = value && this.untracedProjectionIn(value, depth + 1);
        if (found) return found;
      }
      return undefined;
    }
    if (depth < 4 && plain.kind === k.ArrayLiteralExpression) {
      for (const element of (plain as Ast.ArrayLiteralExpression).elements) {
        const found = this.untracedProjectionIn(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, depth + 1);
        if (found) return found;
      }
      return undefined;
    }
    return this.untracedProjection(plain) ? plain : undefined;
  }

  /**
   * Whether an expression is data typed with some of a schema type's fields holding a whole schema object, from a class
   * component's this.props, which the compiler does not trace. (A function component's prop that has no fragment is said
   * where the data is passed to it, TACTIQL1007: see `projectionBlocked`.)
   */
  protected untracedProjection(expression: Ast.Node): boolean {
    if (!this.classComponentReading(expression) || !this.projectionHoldsWhole(this.typeAt(expression))) return false;
    const value = this.resolve(expression);
    return !value.targets.length && !value.why && !value.param && !value.members && !value.lazy && !value.computed && !value.page && !this.madeHere(expression);
  }

  protected sinkValue(value: Value, expected: Sync.Type, site: Ast.Node, unseen: string | undefined, depth = 0): void {
    const { TypeFlags } = this.host.backend.sync;
    if (this.isLoose(expected)) return;
    if (value.targets.length) this.selectExpected(value.targets, expected, site, unseen, depth);
    if (!value.members && !value.param && !value.lazy && !value.computed) {
      // An object that may hold schema data the compiler cannot trace (a helper's result it
      // cannot follow): what the place reads from it cannot be selected.
      if (value.why && !value.targets.length) this.untraceable(site, value.why);
      // Data typed with some of a schema type's fields that comes from where the compiler cannot trace it (`this.props.todo`
      // of a class component typed `Omit<Todo, 'note'>`), handed where its reads are out of sight: what is read of a whole
      // schema object it holds (`author`) cannot be selected, as for the schema type itself (see `sink`).
      else if (!value.targets.length && unseen !== undefined && depth === 0 && !this.madeHere(site) && this.projectionHoldsWhole(expected)) this.untraceable(site, undefined);
      return;
    }
    const type = this.withoutNullish(this.constraintOf(expected));
    if (type.flags & TypeFlags.Union) {
      // `{ kind: 'a'; t: { text: string } } | { kind: 'b' }`: whichever member the object is.
      const objects = { ...value, targets: EMPTY.targets };
      for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) this.sinkValue(objects, member, site, unseen, depth);
      return;
    }
    if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection))) return;
    const properties = this.checker.getPropertiesOfType(type);
    const passed = value.param && !value.members ? properties
      : properties.filter(({ name }) => value.members?.has(name) || value.lazy?.has(name));
    this.facts.prefetchPropertyTypes(passed, type);
    for (const property of passed) {
      const nodes = value.members?.get(property.name);
      const propertyType = this.facts.propertyType(type, property.name);
      if (!propertyType) continue;
      if (nodes) {
        for (const member of nodes) this.sink(member, propertyType, unseen);
        continue;
      }
      const lazy = value.lazy?.get(property.name);
      if (lazy) {
        const member = lazy();
        if (member.why && !member.targets.length) this.untraceable(site, member.why);
        else this.sinkValue(member, propertyType, site, unseen, depth + 1);
        continue;
      }
      if (value.param && !value.members) {
        const path: ParamPath = { ...value.param, path: [...value.param.path, property.name] };
        const slot = this.slotTarget(path);
        if (slot.length) this.selectExpected(slot, propertyType, site, unseen, depth + 1);
      }
    }
    // Members only an index signature types (`Record<string, { text: string }>`,
    // `Record<number, ...>`, `{ [key: \`item-${number}\`]: ... }`).
    // Members of an object a call returned (`lazy`) count as much as those written inline.
    const named = new Set(properties.map((property) => property.name));
    const unnamed = [...(value.members?.keys() ?? []), ...(value.lazy?.keys() ?? [])].filter((name) => !named.has(name));
    const infos = unnamed.length ? this.checker.getIndexInfosOfType(type) : [];
    for (const name of infos.length ? unnamed : []) {
      for (const info of this.indexInfosFor(infos, name)) {
        const nodes = value.members?.get(name);
        if (nodes) {
          for (const member of nodes) this.sink(member, info.valueType, unseen);
          continue;
        }
        const member = value.lazy!.get(name)!();
        if (member.why && !member.targets.length) this.untraceable(site, member.why);
        else this.sinkValue(member, info.valueType, site, unseen, depth + 1);
      }
    }
    // `{ [key]: todo }`: each property and index signature the key may name.
    for (const { key, get } of value.computed ?? []) {
      const keyType = key && this.typeAt(key);
      const places = [
        ...properties.filter((property) => this.keyMayName(keyType, property.name)).map((property) => this.facts.propertyType(type, property.name)),
        ...this.checker.getIndexInfosOfType(type).filter((info) => this.keyMayIndex(keyType, info.keyType)).map((info) => info.valueType),
      ];
      if (!places.length) continue;
      const member = get();
      if (member.why && !member.targets.length) this.untraceable(site, member.why);
      else for (const place of places) if (place) this.sinkValue(member, place, site, unseen, depth + 1);
    }
  }

  /** Whether a computed key of this type (undefined: a key out of sight) may be the property `name`. */
  private keyMayName(keyType: Sync.Type | undefined, name: string): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!keyType || keyType.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
    const numeric = name !== '' && String(Number(name)) === name;
    return this.checker.isTypeAssignableTo(this.checker.getStringLiteralType(name), keyType) ||
      (numeric && this.checker.isTypeAssignableTo(this.checker.getNumberLiteralType(Number(name)), keyType));
  }

  /** Whether a computed key of this type may be covered by an index signature keyed by `indexType`. */
  private keyMayIndex(keyType: Sync.Type | undefined, indexType: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!keyType || keyType.flags & (TypeFlags.Any | TypeFlags.Unknown) || indexType.flags & TypeFlags.String) return true;
    return this.checker.isTypeAssignableTo(keyType, indexType) || this.checker.isTypeAssignableTo(indexType, keyType);
  }

  /** The index signatures a property name is typed by: string ones, number ones for numeric names, matching patterns. */
  private indexInfosFor(infos: readonly Sync.IndexInfo[], name: string): Sync.IndexInfo[] {
    const { TypeFlags } = this.host.backend.sync;
    const numeric = name !== '' && String(Number(name)) === name;
    return infos.filter((info) => {
      const key = info.keyType;
      if (key.flags & TypeFlags.String) return true;
      if (key.flags & TypeFlags.Number) return numeric;
      const literal = numeric
        ? [this.checker.getStringLiteralType(name), this.checker.getNumberLiteralType(Number(name))]
        : [this.checker.getStringLiteralType(name)];
      return literal.some((candidate) => this.checker.isTypeAssignableTo(candidate, key));
    });
  }
}
