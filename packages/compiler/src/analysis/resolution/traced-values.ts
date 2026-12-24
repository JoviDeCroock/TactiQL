/**
 * Where the data in an expression comes from (`resolve`): the values it can be, as targets in the queries and
 * fragments of the module, joined where there are several, and the steps that lose it.
 */
import { getNamedType, getNullableType, isCompositeType, isListType, isNonNullType } from 'graphql';
import { basename } from 'node:path';
import { type ComputedMember, type FnNode, type Target, type Value } from '../analysis-types.ts';
import { dedupeTargets, lazyValue } from '../analyze-functions.ts';
import { CYCLE, EMPTY } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { type Lazy } from '../../checker/text-reads.ts';
import { WrittenObjects } from './written-objects.ts';

export abstract class TracedValues extends WrittenObjects {
  protected values = new Map<string, Value>();
  protected resolving = new Set<string>();
  /** Bumped whenever a cycle cuts resolution short; values computed meanwhile are not cached. */
  protected cycles = 0;
  /** Bumped whenever a binding is read for its own value while nothing is known of it: what is read of it is not known either. */
  protected unknownYet = 0;
  /** Where fields written anew that read themselves are written, once worked out: `values` holds what they are. */
  protected readonly anewSettled = new Set<string>();
  protected abstract resolveUncached(node: Ast.Node): Value;
  /** What an expression is written as (in `LostReads`). */
  protected abstract writtenValue(expression: Ast.Node): Ast.Node;
  /**
   * For a fix that hands code out of sight plain data in place of `input`: the paths of the data's fields the code names
   * around `at`, so the plain object keeps what is read through it. They are the keys written in the call
   * (`get(todo, 'author.name')`, `['author', 'name']` or a const of them), in the call that made its function
   * (`fp.get('author.name')(todo)`, `const name = fp.get('author.name')`), and what is read of its result
   * (`defaultsDeep({}, todo).author.name`, `get(omitBy(todo, f), 'author.name')`). Each path ends where it leaves the
   * schema, at a list or at a field that takes arguments. Empty where nothing names a field.
   */
  protected namedPaths(at: Ast.Node, input: Ast.Node, typenames: readonly string[]): string[] {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const raw: string[][] = [];
    const inside = (node: Ast.Node) => input.getStart(this.sourceFile) >= node.getStart(this.sourceFile) && input.end <= node.end;
    const keys = (node: Ast.Node): void => {
      const value = this.skipOuter(node);
      if (inside(value)) return;
      const literal = this.literalKey(value);
      if (literal !== undefined) {
        raw.push(literal.split('.'));
        return;
      }
      if (value.kind === k.ArrayLiteralExpression) {
        const steps = (value as Ast.ArrayLiteralExpression).elements.map((element) => this.literalKey(element));
        if (steps.length && steps.every((step) => step !== undefined)) raw.push(steps as string[]);
        return;
      }
      const type = this.withoutNullish(this.typeAt(value));
      if (type.flags & TypeFlags.StringLiteral) raw.push((type as Sync.StringLiteralType).value.split('.'));
      else if (this.checker.isTupleType(type) && type.isTypeReference()) {
        const steps = this.checker.getTypeArguments(type).map((step) => step.flags & TypeFlags.StringLiteral ? (step as Sync.StringLiteralType).value : undefined);
        if (steps.length && steps.every((step) => step !== undefined)) raw.push(steps as string[]);
      }
    };
    if (at.kind === k.CallExpression) {
      for (const argument of (at as Ast.CallExpression).arguments) keys(argument);
      // The calls that made the function called: `fp.get('author.name')(todo)`, or one kept in a const and called by its name.
      let callee: Ast.Node = this.skipOuter((at as Ast.CallExpression).expression);
      for (let depth = 0; depth < 4; depth++) {
        if (callee.kind === k.Identifier) {
          const declaration = this.declarationOf(callee as Ast.Identifier);
          const initializer = declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
            ? (declaration as Ast.VariableDeclaration).initializer : undefined;
          if (!initializer) break;
          callee = this.skipOuter(initializer);
        }
        if (callee.kind !== k.CallExpression) break;
        for (const argument of (callee as Ast.CallExpression).arguments) keys(argument);
        callee = this.skipOuter((callee as Ast.CallExpression).expression);
      }
    }
    // What is read of the result: names read off it, or keys of a call it is handed to.
    let outer: Ast.Node = at;
    while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
    const read: string[] = [];
    let access: Ast.Node = outer;
    while (access.parent?.kind === k.PropertyAccessExpression && same((access.parent as Ast.PropertyAccessExpression).expression, access)) {
      access = access.parent;
      read.push((access as Ast.PropertyAccessExpression).name.text);
      while (access.parent && this.isWrapper(access.parent)) access = access.parent;
    }
    if (read.length) raw.push(read);
    else if (outer.parent?.kind === k.CallExpression && (outer.parent as Ast.CallExpression).arguments.some((argument) => same(argument, outer))) {
      for (const argument of (outer.parent as Ast.CallExpression).arguments) if (!same(argument, outer)) keys(argument);
    }
    const out: string[] = [];
    for (const steps of raw) {
      const kept: string[] = [];
      let types = typenames;
      for (const step of steps) {
        const field = types.map((typename) => this.schema.field(typename, step)).find((each) => !!each);
        if (!field) break;
        kept.push(step);
        const nullable = getNullableType(field.type);
        const named = getNamedType(field.type);
        if (field.args.length || isListType(nullable) || !isCompositeType(named)) break;
        types = [named.name];
      }
      const path = kept.join('.');
      if (kept.length && !out.includes(path)) out.push(path);
    }
    return out;
  }

  /**
   * The properties of a plain object that keeps each of `paths` of data of `typenames` where it is (`author: { name:
   * todo.author.name }`), so what reads a path of it finds it: one that moved a field (`author: todo.author.name`) would
   * read undefined there. A field that may be null stays null (`author: todo.author && { name: todo.author.name }`).
   * `operand` is the data as written in the fix (`todo`, `(row.author ?? {})`).
   */
  protected plainFields(typenames: readonly string[], operand: string, paths: readonly string[]): string[] {
    const build = (types: readonly string[], at: string, of: readonly string[]): string[] => {
      const firsts = [...new Set(of.map((path) => path.split('.')[0]!))];
      return firsts.map((first) => {
        const value = `${operand}${at}.${first}`;
        const deeper = of.filter((path) => path.startsWith(`${first}.`)).map((path) => path.slice(first.length + 1));
        const field = types.map((typename) => this.schema.field(typename, first)).find((each) => !!each);
        if (of.includes(first) || !deeper.length || !field) return `${first}: ${value}`;
        const inner = `{ ${build([getNamedType(field.type).name], `${at}.${first}`, deeper).join(', ')} }`;
        return `${first}: ${isNonNullType(field.type) ? inner : `${value} && ${inner}`}`;
      });
    };
    return build(typenames, '', paths);
  }

  // ---------------------------------------------------------------------------
  // Resolution: where does the data in an expression come from?
  // ---------------------------------------------------------------------------

  protected resolve(node: Ast.Node): Value {
    const key = keyOf(node);
    const known = this.values.get(key);
    if (known) return known;
    if (this.resolving.has(key)) {
      // A value that depends on itself (`t = t.done ? t : other`): this path adds
      // nothing new, but what was computed meanwhile is incomplete.
      this.cycles++;
      return CYCLE;
    }
    this.resolving.add(key);
    const { cycles, unknownYet } = this;
    let value = this.resolveUncached(node);
    this.resolving.delete(key);
    // `t.author.todos[0]` in `t = t.author.todos[0]`, read before anything is known of `t`: not a value that cannot be traced.
    if (this.unknownYet !== unknownYet && this.saysNothingYet(value)) value = CYCLE;
    // (One a field written anew reads itself through, worked out meanwhile: as it was found there, see `anewValue`.)
    if (this.anewSettled.has(key)) return this.values.get(key)!;
    if (this.cycles === cycles || !this.resolving.size) this.values.set(key, value);
    return value;
  }

  /** Whether a value found from a binding nothing is known of yet says nothing itself. */
  protected saysNothingYet(value: Value): boolean {
    return !value.targets.length && !value.why && !value.members && !value.lazy && !value.param && !value.result && !value.feed && !value.open &&
      !value.sealed && !value.computed?.length;
  }

  /**
   * Where a value that may be one of several expressions comes from. When one of them
   * carries schema data that cannot be traced, neither can the whole: reads on it
   * would be attributed to the others only.
   */
  protected union(nodes: readonly (Ast.Node | undefined)[], chosen = false): Value {
    const present = nodes.filter((node): node is Ast.Node => !!node);
    // Made of a binding nothing is known of yet (`{ ...row, text }` in `rows = rows.map(...)`): not lost, known in the next round.
    const pending = new Set<Value>();
    const values = present.map((node) => {
      const { unknownYet } = this;
      const value = this.resolve(node);
      if (this.unknownYet !== unknownYet) pending.add(value);
      return value;
    });
    // An object or a list the code made (`todos.map((todo) => ({ todo }))`) is followed by its members.
    // (A feed, `[feed, remove]`, also as a function returns it, is followed by its pages.)
    const lost = (value: Value) => value !== CYCLE && !pending.has(value) && !value.targets.length && !value.param && !value.feed && !value.lazy?.has('pages') && !value.sealed;
    this.prefetchTypes(present.filter((_, index) => lost(values[index]!)));
    for (let index = 0; index < present.length; index++) {
      const value = values[index]!;
      // (Data in a box it is lost with, `Record<string, Todo>`, too.)
      // (A fixture of `mock()`, in a list or not, holds no data of a query: it selects nothing.)
      if (lost(value) && !this.isEmptyLiteral(present[index]!) && !value.why && this.isMockValue(present[index]!)) continue;
      // (Nor, for a branch of a `?:` (`chosen`), a list or object written in this module that nothing puts into,
      // `wide ? fullColumns : compactColumns`: as when it is given alone, see `sink`.)
      if (chosen && lost(value) && !value.why && this.madeHere(present[index]!, 0, true)) continue;
      if (lost(value) && !this.isEmptyLiteral(present[index]!) && !this.sealedHelper(present[index]!) &&
          (this.carriedAt(present[index]!).length || (!!value.why && this.heldTypenames(this.typeAt(present[index]!)).length > 0))) {
        // (Nor such a list beside the data where a library hands a callback what it was given, `useReactTable({ data: todos,
        // columns })` of a module's `const columns: ColumnDef<Todo>[] = [{ accessorKey: 'text' }]`: it holds no data of a
        // query, and the rows are the data's. Asked only here, where it would lose the rest: it asks who writes the list.)
        // (A list or an object written out, not a collection made empty, `new Map()`, whose loss is said where it is read.)
        if (!chosen && present.length > 1 && !value.why && [this.kind.ArrayLiteralExpression, this.kind.ObjectLiteralExpression]
          .includes(this.skipOuter(this.writtenValue(present[index]!)).kind) && this.madeHere(present[index]!, 0, true)) continue;
        return { targets: EMPTY.targets, why: value.why ?? this.untracedStep(present[index]!) };
      }
    }
    // What a generic function is given, or nothing (`connection?.edges ?? []`): what it is given.
    const given = values.find((value) => value.param);
    if (given && present.every((node, index) => values[index] === given || this.isEmptyLiteral(node) || this.isNullish(node) || this.primitiveOnly(node) ||
        this.sameParameter(values[index]!, given))) return given;
    // A list of objects the code makes, or nothing (`todos?.map((todo) => ({ todo })) ?? []`), is still that list.
    const merged = this.mergeValues(values);
    // What the value is being resolved from, or nothing (`m.get(key) ?? []` in what is put into `m`): no more than that.
    if (merged !== CYCLE && values.includes(CYCLE) && !merged.targets.length && !merged.why && !merged.members && !merged.lazy && !merged.param &&
        !merged.result && !merged.computed?.length) return CYCLE;
    const made = values.filter((value, index) => value !== CYCLE && !this.isEmptyLiteral(present[index]!));
    return made.length && made.every((value) => value.page) && !merged.page ? { ...merged, page: true } : merged;
  }

  /** Whether two values are the same member of what the caller passes, and nothing else. */
  private sameParameter(value: Value, other: Value): boolean {
    const [a, b] = [value.param, other.param];
    return !!a && !!b && same(a.fn, b.fn) && a.index === b.index && a.path.join('.') === b.path.join('.') &&
      ![value, other].some((each) => each.targets.length || each.members || each.lazy || each.computed || each.why || each.open);
  }

  /**
   * Why a value that may hold schema data cannot be traced, named by the step that
   * stops the compiler: a field of a class, a list or collection kept at module level,
   * or else the expression itself.
   */
  private untracedStep(node: Ast.Node): string {
    const k = this.kind;
    const inner = this.skipOuter(node);
    const text = this.text(node);
    if (inner.kind === k.PropertyAccessExpression || inner.kind === k.ElementAccessExpression) {
      const receiver = this.skipOuter((inner as Ast.PropertyAccessExpression).expression);
      const symbol = receiver.kind === k.ThisKeyword ? undefined : this.checker.getTypeAtLocation(receiver).getSymbol?.();
      const isClass = receiver.kind === k.ThisKeyword || (!!symbol && !!(symbol.flags & this.host.backend.sync.SymbolFlags.Class) && !isExternalPath(symbol.declarations[0]?.path ?? ''));
      if (isClass) {
        return `"${text}" is a field of a class instance, and what its methods put into it is not followed. ` +
          'Keep the data in a local of the function that reads it (const list: Todo[] = [], filled with list.push(todo)), or pass it as an argument';
      }
      const held = receiver.kind === k.Identifier ? this.moduleLevelWhy(text, receiver) : undefined;
      if (held) return held;
    }
    // `Object.assign(draft, todo.details)` onto an object made before it: not a list to fill, the data to copy.
    let call: Ast.Node = node;
    while (call.parent && this.isWrapper(call.parent)) call = call.parent;
    const assigned = call.parent?.kind === k.CallExpression ? call.parent as Ast.CallExpression : undefined;
    const member = assigned && same(assigned.arguments[0], call) && assigned.arguments.length === 2 ? this.calleeMember(assigned.expression) : undefined;
    if (member?.name === 'assign' && this.isGlobalObject(member.receiver, 'Object')) {
      return `"${text}" is an object made before Object.assign() puts data into it, and reads of what it holds cannot be followed back to that data. ` +
        this.copyHint(assigned!.arguments[1]!);
    }
    if (inner.kind === k.Identifier) {
      const declaration = this.declarationOf(inner);
      const elsewhere = declaration && declaration.getSourceFile().fileName !== this.file;
      const moduleLevel = declaration?.kind === k.VariableDeclaration && declaration.parent?.parent?.kind === k.VariableStatement &&
        declaration.parent.parent.parent?.kind === k.SourceFile;
      if (declaration?.kind === k.VariableDeclaration && (elsewhere || moduleLevel)) {
        return `"${text}" is ${elsewhere ? `declared in ${basename(declaration.getSourceFile().fileName)}` : 'declared at module level'}, and what is put into it is not followed: ` +
          'it keeps data across renders and queries. Make the list in the function that reads it (const list: Todo[] = [], filled with list.push(todo))';
      }
    }
    const filled = this.containerStep(inner);
    if (filled) return filled;
    // `[...new Bag(todos)]`: what an iterator of the project's yields is not followed (only a list's items are).
    if (inner.kind === k.SpreadElement && !this.facts.isList(this.withoutNullish(this.typeAt((inner as Ast.SpreadElement).expression)))) {
      return `"${this.text((inner as Ast.SpreadElement).expression)}" is spread by its iterator, and the compiler does not follow what an ` +
        'iterator yields to where it is read (it follows the items of a list). Spread or map the list of data itself instead';
    }
    // `const { promise, resolve } = Promise.withResolvers<Todo>()`: what `resolve` is given is not followed to the promise.
    const made = inner.kind === k.Identifier ? this.declarationOf(inner) : undefined;
    const holder = made?.kind === k.BindingElement ? made.parent?.parent : undefined;
    const init = holder?.kind === k.VariableDeclaration ? (holder as Ast.VariableDeclaration).initializer : undefined;
    if (init && this.skipOuter(init).kind === k.CallExpression && /^Promise\.withResolvers\b/.test(this.text((this.skipOuter(init) as Ast.CallExpression).expression))) {
      return `"${text}" is made by Promise.withResolvers(), and the compiler does not follow what its "resolve" is given to where the ` +
        'promise is read. Make the promise of the data itself (`Promise.resolve(todo)`), or read the fields where it is resolved';
    }
    // `Object.values(byId)` of a parameter typed `Record<string, Todo>`: no fragment is made for the values of a record.
    const values = inner.kind === k.CallExpression && /^Object\.(values|entries)$/.test(this.text((inner as Ast.CallExpression).expression))
      ? (inner as Ast.CallExpression).arguments[0] : undefined;
    const record = values && this.skipOuter(values);
    const parameter = record?.kind === k.Identifier ? this.declarationOf(record) : undefined;
    if (parameter?.kind === k.Parameter && parameter.parent && this.isFnNode(parameter.parent)) {
      const of = this.facts.carried(this.typeAt(inner));
      const fn = this.functionName(parameter.parent as FnNode);
      if (of.length && fn) {
        return `"${this.text(record!)}" is a parameter of "${fn}" typed ${this.checker.typeToString(this.typeAt(record!))}, and the compiler makes a fragment ` +
          `for a parameter that is a schema type or a list of one, not for the values of a record. Take a list ` +
          `(${this.text(record!)}: readonly ${of.join(' | ')}[]) and pass Object.values(...) where "${fn}" is called`;
      }
    }
    return `"${text}" may be the value here, and it cannot be traced`;
  }

  /**
   * A member of an object declared at module level or in another module (`store.opened` of `const store = { opened: [], open(t)
   * { this.opened.push(t); } }`): it keeps data across renders and queries, what is put into it is not followed, and only ids
   * can be kept there. Undefined for any other receiver.
   */
  /** `store.opened` read where it is, of an object declared at module level (see `moduleLevelWhy`). */
  protected moduleMemberWhy(node: Ast.Node): string | undefined {
    const inner = this.skipOuter(node);
    if (inner.kind !== this.kind.PropertyAccessExpression) return undefined;
    const receiver = this.skipOuter((inner as Ast.PropertyAccessExpression).expression);
    return receiver.kind === this.kind.Identifier ? this.moduleLevelWhy(this.text(node), receiver) : undefined;
  }

  private moduleLevelWhy(text: string, receiver: Ast.Node): string | undefined {
    const k = this.kind;
    const declaration = this.declarationOf(receiver);
    if (declaration?.kind !== k.VariableDeclaration) return undefined;
    const elsewhere = declaration.getSourceFile().fileName !== this.file;
    const moduleLevel = declaration.parent?.parent?.kind === k.VariableStatement && declaration.parent.parent.parent?.kind === k.SourceFile;
    if (!elsewhere && !moduleLevel) return undefined;
    const one = this.facts.isList(this.withoutNullish(this.typeAt(receiver.parent!))) ? 'each one' : 'it';
    return `"${text}" belongs to "${this.text(receiver)}", declared ${elsewhere ? `in ${basename(declaration.getSourceFile().fileName)}` : 'at module level'}, ` +
      'and what is put into it is not followed: it keeps data across renders and queries. Keep ids there instead (todo.id in place of todo), ' +
      `and look ${one} up in the query's current data where it is read (todos.find((todo) => todo.id === id))`;
  }

  /**
   * Why a list or collection the code makes holds data that cannot be traced, read
   * directly or through what reads it (`Object.values(rec)`, `m.values()`): it is handed on,
   * or filled in a step that is not followed (a list taken out of it by iteration, a
   * method of it). Says the forms that are.
   */
  private containerStep(node: Ast.Node, depth = 0): string | undefined {
    const k = this.kind;
    const inner = this.skipOuter(node);
    if (inner.kind === k.CallExpression && depth < 2) {
      const call = inner as Ast.CallExpression;
      const member = this.calleeMember(call.expression);
      for (const candidate of [...(member ? [member.receiver] : []), ...call.arguments]) {
        const step = this.containerStep(candidate, depth + 1);
        if (step) return step;
      }
      return undefined;
    }
    if (inner.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(inner);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    const { name, initializer } = declaration as Ast.VariableDeclaration;
    if (name.kind !== k.Identifier || !initializer || !this.isContainer(initializer)) return undefined;
    const label = (name as Ast.Identifier).text;
    const handed = this.fillsOf(name as Ast.Identifier, label, undefined, true);
    if (typeof handed === 'string') return handed;
    const made = this.skipOuter(initializer);
    const callee = made.kind === k.NewExpression ? this.text(this.skipOuter((made as Ast.NewExpression).expression)) : undefined;
    const form = callee === 'Map' || callee === 'WeakMap'
      ? `${label}.set(key, [...(${label}.get(key) ?? []), todo]), or group with Map.groupBy(todos, (todo) => key)`
      : callee === 'Set' || callee === 'WeakSet' ? `${label}.add(todo)`
      : made.kind === k.ObjectLiteralExpression ? `(${label}[key] ??= []).push(todo), or group with Object.groupBy(todos, (todo) => key)`
      : `${label}.push(todo)`;
    return `"${label}" is filled in a step the compiler does not follow: it follows set, add, push and assignments by key on "${label}" itself, ` +
      `or on a list read from it by key (${label}${callee === 'Map' || callee === 'WeakMap' ? '.get(key)!' : '[key]!'}.push(todo)), not a list taken out of it otherwise ` +
      `(by iteration, values() or a callback). Fill it with ${form}`;
  }

  /** For data handed whole to `Object.assign(target, data)` onto an object made before it: the copy that is followed. */
  protected copyHint(data: Ast.Node): string {
    const text = this.text(data);
    const list = this.skipOuter(data);
    // (`Object.assign(draft, [first])` puts items in a list: an object made of them is no list.)
    if (list.kind === this.kind.ArrayLiteralExpression) {
      const { elements } = list as Ast.ArrayLiteralExpression;
      return `Make the list anew where it is used instead, [${elements.map((element) => `${this.text(element)}, `).join('')}...list.slice(${elements.length})] ` +
        'of the list it goes into, and read that: the compiler follows it to the fields read of its items';
    }
    return `Copy it into an object made where it is used instead, Object.assign({}, ${text}) or { ...${text} }, and read the copy: ` +
      'the compiler follows that to the fields read from it';
  }

  /** `[]`, `Array<Todo>()` or `{}`, cast or not (`[] as Todo[]`, the seed of a `reduce`): typed to hold schema data, it holds none. */
  protected isEmptyLiteral(node: Ast.Node): boolean {
    const inner = this.skipOuter(node);
    return this.isEmptyArray(inner) || inner.kind === this.kind.ObjectLiteralExpression && !(inner as Ast.ObjectLiteralExpression).properties.length;
  }

  /** `new Map()` or `new Set()` of the standard library, given nothing or an empty list. */
  protected isEmptyCollection(node: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    if (inner.kind !== k.NewExpression) return false;
    const created = inner as Ast.NewExpression;
    const callee = this.skipOuter(created.expression);
    if (callee.kind !== k.Identifier || !['Map', 'Set', 'WeakMap', 'WeakSet'].includes((callee as Ast.Identifier).text)) return false;
    const declarations = this.symbolAt(callee)?.declarations ?? [];
    if (!this.outOfSight(declarations)) return false;
    const args = created.arguments ?? [];
    return !args.length || (args.length === 1 && (this.isEmptyLiteral(args[0]!) || this.isNullish(args[0]!)));
  }

  /** A value that may be any of several, none of which is untraceable schema data. */
  protected mergeValues(values: readonly Value[]): Value {
    if (values.length === 1) return values[0]!;
    // Values that each hold no data of a query (see `sealedHelper`): so does what they make together.
    if (values.length && values.every((value) => value !== CYCLE && value.sealed && !value.targets.length)) return { targets: EMPTY.targets, sealed: true };
    const targets: Target[] = [];
    let members: Map<string, Ast.Node[]> | undefined;
    let lazy: Map<string, (() => Value)[]> | undefined;
    let open = false;
    const results: (() => Value)[] = [];
    const computed: ComputedMember[] = [];
    for (const value of values) {
      targets.push(...value.targets);
      if (value.computed) computed.push(...value.computed);
      if (value.result) results.push(value.result);
      if (value.members) {
        members ??= new Map();
        for (const [name, nodes] of value.members) members.set(name, [...(members.get(name) ?? []), ...nodes]);
      }
      if (value.lazy) {
        lazy ??= new Map();
        for (const [name, get] of value.lazy) lazy.set(name, [...(lazy.get(name) ?? []), get]);
      }
      open ||= !!value.open || !!value.param;
    }
    if (results.length) {
      const result = lazyValue(() => this.mergeLost(results.map((get) => get())));
      return { ...this.mergeValues(values.map(({ result: _, ...value }) => value)), result };
    }
    if (lazy && members) {
      // Rare (an object literal or a call's result): read through both.
      for (const [name, nodes] of members) lazy.set(name, [...(lazy.get(name) ?? []), () => this.union(nodes)]);
      members = undefined;
    }
    const withComputed = computed.length ? { computed } : {};
    if (lazy) {
      const merged = new Map<string, Lazy<Value>>();
      for (const [name, gets] of lazy) merged.set(name, lazyValue(() => this.mergeLost(gets.map((get) => get()))));
      return { targets: this.withWritten(dedupeTargets(targets), undefined, merged, computed), lazy: merged, open, ...withComputed };
    }
    if (members) return { targets: this.withWritten(dedupeTargets(targets), members, undefined, computed), members, open, ...withComputed };
    return targets.length ? { targets: dedupeTargets(targets) } : EMPTY;
  }

  /** `mergeValues` for values that may be untraceable: then so is the whole. */
  protected mergeLost(values: readonly Value[]): Value {
    const lost = values.find((value) => value.why && !value.targets.length && !value.param && !value.members && !value.lazy);
    return lost ?? this.mergeValues(values);
  }
}
