/**
 * Fields linking adds beside those the code reads: keys and typenames for the cache, optimistic values, pages.
 */
import { getNamedType, getNullableType, isAbstractType, isCompositeType, isInterfaceType, isListType, isNonNullType, isObjectType, type GraphQLInterfaceType, type GraphQLObjectType, type GraphQLOutputType } from 'graphql';
import { createSelectionSet, walkSelectionSets, type Argument, type FieldNode, type FragmentIR, type SelectionSet } from '../../ir.ts';
import { printArguments } from '../../shared/print.ts';
import { cloneSet, hash } from '../link-functions.ts';
import type { LinkResult } from '../link.ts';
import { carriesReads, type EventReads, eventValues, isRead, isVariable } from './event-values.ts';
import { LinkState } from './link-state.ts';

export abstract class AddedFields extends LinkState {
  /**
   * What a mutation result or subscription event selects for the cache, whatever its
   * caller reads: a payload's objects with key fields (`IssuePayload { issue { id } }`),
   * so a caller that reads only `userErrors` still updates the issue on screen (of a union of payloads,
   * those of each member, also one the code does not read); and, for a
   * subscription's event or with `mutationResults: 'shared'`, on every object with key fields,
   * the fields without arguments that other queries of the project select on its type (an object field with
   * its key fields only). Fields added are noted for `tactiql print`. Returns whether any was.
   *
   * An interface or union is selected per type it can be: the key fields of each where the
   * interface does not have them (`... on Bot { id }`), and what queries select only on the
   * types the code narrowed to (`... on Todo { id text }`). Which fields are what queries
   * select is the host's to say (`sharedFields`): with urql's document cache, those that
   * leave a query alone after the mutation (see `Compiler.link`). A field two of those types return
   * differently (`Todo.author: User`, `Comment.author: User!`) cannot be selected under one
   * name, which GraphQL rejects: it is left out where it would be added, for every type, and
   * a field the caller reads itself always stays.
   */
  protected forTheCache(root: SelectionSet, fragments: ReadonlyMap<string, FragmentIR>): boolean {
    const { schema } = this.host;
    const keysOf = (type: string) => this.host.keyFields?.(type) ?? [];
    const kind = this.operation.operation;
    const shared = kind !== 'query' && this.host.sharesResult?.(kind) ? this.host.sharedFields : undefined;
    let noted = false;
    const add = (set: SelectionSet, name: string, child: string | undefined, note: string) => {
      if (set.fields.has(name)) return;
      set.fields.set(name, { key: name, name, args: [], set: child === undefined ? undefined : createSelectionSet(child), cond: null, note });
      noted = true;
    };
    const keyedTypes = (name: string) => {
      const type = schema.getType(name);
      if (!type) return [];
      const types = isAbstractType(type) ? schema.getPossibleTypes(type).map((each) => each.name) : [name];
      return types.filter((each) => keysOf(each).length > 0);
    };
    const keyed = (type: string) => !!schema.getType(type) && keysOf(type).length > 0;
    /** A union or an interface without key fields of its own that is always an object with key fields: a link, as one to an object type is. */
    const keyedMembers = (name: string) => {
      const type = schema.getType(name);
      return !!type && isAbstractType(type) && schema.getPossibleTypes(type).length > 0 && schema.getPossibleTypes(type).every((each) => keysOf(each.name).length > 0);
    };
    // The types the code narrowed to at an interface or union: what it wrote `... on Todo` for.
    // Only those carry what other queries read (see below); the rest get their keys.
    const narrowed = new Set<SelectionSet>();
    for (const field of root.fields.values()) if (field.set) walkSelectionSets(field.set, (set) => { for (const inline of set.inline.values()) narrowed.add(inline); });
    /** An interface or union set: a set per type it can be that has key fields, with those the set does not select. */
    const concrete = (set: SelectionSet) => {
      const type = schema.getType(set.type);
      if (!type || !isAbstractType(type)) return;
      const inherited = keysOf(set.type);
      for (const possible of schema.getPossibleTypes(type)) {
        const keys = keysOf(possible.name);
        if (!keys.length) continue;
        let inline = set.inline.get(possible.name);
        const missing = keys.filter((key) => !inherited.includes(key) && !inline?.fields.has(key));
        if (!inline && !missing.length) continue;
        if (!inline) set.inline.set(possible.name, (inline = createSelectionSet(possible.name)));
        for (const key of missing) add(inline, key, undefined, 'selected for the cache');
      }
    };

    // Each response key, in the set fields merge into (with its inline fragments and the
    // fragments spread there), by the shape of its response as GraphQL compares them: the
    // field, its lists and non-nulls, and which scalar or enum it ends in (`author: {}`
    // and `author: {}!` cannot merge).
    type Shapes = Map<SelectionSet, Map<string, Set<string>>>;
    const shapeOf = (owner: string, name: string) => {
      const type = schema.getType(owner);
      const definition = isObjectType(type) || isInterfaceType(type) ? type.getFields()[name] : undefined;
      if (!definition) return `${name}: ?`;
      const print = (of: GraphQLOutputType): string =>
        isNonNullType(of) ? `${print(of.ofType)}!` : isListType(of) ? `[${print(of.ofType)}]` : isCompositeType(of) ? '{}' : of.name;
      return `${name}: ${print(definition.type)}`;
    };
    /** The type as the schema writes it: two objects of one shape can still have key fields of other types below. */
    const typeOf = (owner: string, name: string) => {
      const type = schema.getType(owner);
      return isObjectType(type) || isInterfaceType(type) ? String(type.getFields()[name]?.type) : '?';
    };
    const keysIn = (group: SelectionSet, shapes: Shapes, print = shapeOf) => {
      let known = shapes.get(group);
      if (known) return known;
      known = new Map();
      const seen = new Set<string>();
      const collect = (set: SelectionSet) => {
        for (const field of set.fields.values()) {
          if (field.name.startsWith('__')) continue;
          let at = known!.get(field.key);
          if (!at) known!.set(field.key, (at = new Set()));
          at.add(print(set.type, field.name));
        }
        for (const inline of set.inline.values()) collect(inline);
        for (const spread of set.spreads.values()) {
          const fragment = fragments.get(spread.name);
          if (fragment && !seen.has(spread.name)) {
            seen.add(spread.name);
            collect(fragment.set);
          }
        }
      };
      collect(group);
      shapes.set(group, known);
      return known;
    };

    // The payload: the root field's object, when it has no key fields itself. A union or interface of payloads
    // (`stop: StopResult!`, `StopPayload | NotFound`): each member that has none, whichever of them the code reads.
    for (const field of root.fields.values()) {
      if (this.operation.operation !== 'mutation' || !field.set) continue;
      const link = (set: SelectionSet, type: GraphQLObjectType | GraphQLInterfaceType, group?: Map<string, Set<string>>) => {
        for (const definition of Object.values(type.getFields())) {
          const { name } = definition;
          if (definition.args.length || set.fields.has(name) || field.set!.fields.has(name)) continue;
          const named = getNamedType(definition.type);
          if (!isCompositeType(named) || !keyedTypes(named.name).length) continue;
          // Two members that return a field of one name as different types (`state: State!`, `state: State`): GraphQL
          // may take them under different response keys only.
          const shape = typeOf(type.name, name);
          const at = group?.get(name);
          const key = at && !(at.size === 1 && at.has(shape)) ? `${name}_${hash(shape).slice(0, 8)}` : name;
          if (group && !at) group.set(name, new Set([shape]));
          if (set.fields.has(key)) continue;
          set.fields.set(key, { key, name, args: [], set: createSelectionSet(named.name), cond: null, note: 'selected for the cache' });
          noted = true;
        }
      };
      const payload = schema.getType(field.set.type);
      if (isObjectType(payload)) {
        if (!keysOf(payload.name).length) link(field.set, payload);
      } else if (payload && isAbstractType(payload)) {
        const group = keysIn(field.set, new Map(), typeOf);
        if (isInterfaceType(payload) && !keysOf(payload.name).length) link(field.set, payload, group);
        for (const member of schema.getPossibleTypes(payload)) {
          if (keysOf(member.name).length) continue;
          const inline = field.set.inline.get(member.name) ?? createSelectionSet(member.name);
          link(inline, member, group);
          if (inline.fields.size) field.set.inline.set(member.name, inline);
        }
      }
    }
    for (const field of root.fields.values()) if (field.set) walkSelectionSets(field.set, concrete);

    if (!shared) return noted;
    const sharedReads = this.sharedReads ??= new Map<string, readonly string[]>();
    const readsOf = (type: string) => {
      let reads = sharedReads.get(type);
      if (!reads) sharedReads.set(type, (reads = shared(type)));
      return reads;
    };
    // The sets written now, before any is added to, with the set each inline one merges into.
    const sets: SelectionSet[] = [];
    const parents = new Map<SelectionSet, SelectionSet>();
    for (const field of root.fields.values()) {
      if (!field.set) continue;
      walkSelectionSets(field.set, (set) => {
        sets.push(set);
        for (const inline of set.inline.values()) parents.set(inline, parents.get(set) ?? set);
      });
    }
    // A subscription's event asks nothing again: what it carries is all a screen gets of an
    // object it moves a link to. Below the links it adds, it carries what queries read there
    // too, at every level, and a list or an object without keys whole (see `optimisticValues`).
    const event = this.operation.operation === 'subscription';
    const reads = this.eventReads();
    const keyless = (type: GraphQLOutputType) => {
      const named = getNamedType(type);
      return isCompositeType(named) && !keyedTypes(named.name).length;
    };
    const collect = (sets: readonly SelectionSet[]) => {
      const candidates: { set: SelectionSet; name: string; child: string | undefined }[] = [];
      for (const set of sets) {
        if (!keysOf(set.type).length) continue;
        const type = schema.getType(set.type);
        // At an interface or union, only the types the code narrowed to: the document does not
        // depend on what every screen reads of every type a `Node` can be.
        if (!isObjectType(type) || (parents.has(set) && !narrowed.has(set))) {
          // A link to an interface or union an event moves: what queries read only on its members
          // (`owner.__typename === 'Team' ? owner.size : …`) it cannot narrow to.
          if (event && added.has(set) && type && isAbstractType(type)) {
            const shared = isInterfaceType(type) ? type.getFields() : {};
            const members = schema.getPossibleTypes(type).map((each) => each.name)
              .filter((member) => [...readsOf(member), ...(this.host.readsOn?.(member) ?? [])].some((entry) => !Object.hasOwn(shared, entry.replace(/\(.*$/, ''))));
            if (members.length) this.unbrought.add(`what queries read on the members of ${set.type} (${members.sort().join(', ')})`);
          }
          continue;
        }
        const fields = type.getFields();
        const names = new Set(readsOf(set.type));
        // What queries select on an interface the object implements is selected on it too.
        if (isObjectType(type)) for (const parent of type.getInterfaces()) for (const name of readsOf(parent.name)) names.add(name);
        // A read with arguments (`avatar(size: 32)`), which these names leave out: no event can carry
        // it for every query, unless it selects the read itself with the same literal arguments.
        if (event) {
          for (const owner of [set.type, ...type.getInterfaces().map((each) => each.name)]) {
            for (const entry of this.host.readsOn?.(owner) ?? []) {
              if (!entry.includes('(')) continue;
              const field = entry.slice(0, entry.indexOf('('));
              const args = this.host.argumentsRead?.(owner, entry);
              const printed = args && !args.some((arg) => isVariable(arg.value)) ? printArguments(args) : undefined;
              if (printed !== undefined && [...set.fields.values()].some((node) => node.name === field && printArguments(node.args) === printed)) continue;
              this.unbrought.add(`${set.type}.${field}`);
            }
          }
        }
        for (const name of [...names].sort()) {
          const definition = fields[name];
          if (!definition || name.startsWith('__') || set.fields.has(name)) continue;
          if (definition.args.length) {
            if (event) this.unbrought.add(`${set.type}.${name}`);
            continue;
          }
          // The key fields of a type an interface can be: printed where the interface's are not.
          if (parents.has(set) && keysOf(set.type).includes(name)) continue;
          // A link an event added: its key fields are selected as its key, not for other queries.
          if (added.has(set) && keysOf(set.type).includes(name)) continue;
          const named = getNamedType(definition.type);
          if (!isCompositeType(named)) candidates.push({ set, name, child: undefined });
          else if (!isListType(getNullableType(definition.type)) && (keyed(named.name) || (!event && keyedMembers(named.name)))) candidates.push({ set, name, child: named.name });
          else if (event && keyless(definition.type) && (isListType(getNullableType(definition.type)) || carriesReads(reads, named.name))) {
            candidates.push({ set, name, child: named.name });
          } else if (event) this.unbrought.add(`${set.type}.${name}`);
        }
      }

      const shapes: Shapes = new Map();
      for (const { set, name } of candidates) {
        const known = keysIn(parents.get(set) ?? set, shapes);
        let at = known.get(name);
        if (!at) known.set(name, (at = new Set()));
        at.add(shapeOf(set.type, name));
      }
      const next: SelectionSet[] = [];
      for (const { set, name, child } of candidates) {
        if ((shapes.get(parents.get(set) ?? set)!.get(name)?.size ?? 0) > 1) continue;
        add(set, name, child, 'for other queries');
        const node = set.fields.get(name);
        if (!event && child !== undefined && node?.set && !keyed(child)) concrete(node.set);
        if (event && child !== undefined && node?.set && node.note === 'for other queries') {
          // Followed once per type on the way down: a type below itself (`User.manager`) stops there.
          const above = new Set([...(trail.get(set) ?? []), set.type]);
          if (above.has(child)) continue;
          trail.set(node.set, above);
          added.add(node.set);
          concrete(node.set);
          walkSelectionSets(node.set, (each) => {
            next.push(each);
            for (const inline of each.inline.values()) parents.set(inline, parents.get(each) ?? each);
          });
        }
      }
      return next;
    };
    // The sets a subscription added below a link, and the types above each on the way down.
    const added = new Set<SelectionSet>();
    const trail = new Map<SelectionSet, ReadonlySet<string>>();
    for (let todo: readonly SelectionSet[] = sets; todo.length; todo = collect(todo));
    return noted;
  }

  /** What the project reads on each type, each answer kept as what this link depends on (`sharedReads`). */
  private eventReads(): EventReads {
    const { schema, readsOn } = this.host;
    const consulted = this.sharedReads ??= new Map<string, readonly string[]>();
    return {
      schema,
      keysOf: (type) => this.host.keyFields?.(type) ?? [],
      argumentsRead: (owner, entry) => this.host.argumentsRead?.(owner, entry),
      entriesOf: (type) => {
        const object = schema.getType(type);
        const own = [type, ...(isObjectType(object) ? object.getInterfaces().map((each) => each.name) : [])];
        const out: { owner: string; entry: string }[] = [];
        for (const owner of own) {
          let entries = consulted.get(`${owner}()`);
          if (!entries) consulted.set(`${owner}()`, (entries = readsOn?.(owner) ?? []));
          for (const entry of entries) out.push({ owner, entry });
        }
        return out;
      },
    };
  }

  /**
   * What a field an optimistic value writes whole (`FieldNode.whole`) selects: below a list or
   * object, every field the project's queries and fragments read on its type (and the types
   * below it, those with key fields to their fields that are not objects); a field with
   * arguments, once per set of literal arguments it is read with, under the response key those
   * reads have (none without such a read). The result then carries what each query shows of it,
   * except a read with a variable argument (`reactors(first: $n)`), which the mutation cannot
   * repeat: a field below which such a read is left out of `carriedWhole`, and the queries that
   * show it are asked again after the mutation (see the runtime's `optimistic.ts`).
   *
   * A subscription's event asks nothing again, so what it carries is all a screen gets: a list of
   * objects without arguments that the event selects is filled the same way, as if a value wrote
   * it whole, and listed in `entities` where every read below it is carried; the runtime then
   * writes it in place of a query's, as it does a mutation's (its `wholeList`). So is an object
   * without key fields that queries read there, where the event can carry all of it (`objects`).
   */
  protected optimisticValues(root: SelectionSet): void {
    if (!this.host.readsOn) return;
    const reads = this.eventReads();
    const { schema, entriesOf, keysOf } = reads;
    /** The sets of `name` of a type read with arguments: the literal ones, and whether one has a variable. */
    const argumentSets = (type: string, name: string) => {
      const sets: Argument[][] = [];
      let varies = false;
      for (const { owner, entry } of entriesOf(type)) {
        if (!entry.startsWith(`${name}(`)) continue;
        const args = this.host.argumentsRead?.(owner, entry);
        if (!args) continue;
        if (args.some((arg) => isVariable(arg.value))) varies = true;
        else if (!sets.some((each) => printArguments(each) === printArguments(args))) sets.push([...args]);
      }
      return { sets, varies };
    };
    /** Adds the read with these arguments to `set` (merging into one there), filled below; false when something below cannot be carried. */
    const select = (set: SelectionSet, name: string, args: readonly Argument[], seen: ReadonlySet<string>): boolean => {
      const definition = fieldOf(set.type, name);
      if (!definition) return true;
      const named = getNamedType(definition.type);
      const composite = isCompositeType(named);
      const key = args.length ? `${name}_${hash(printArguments(args)).slice(0, 8)}` : name;
      let node = set.fields.get(key);
      if (!node) set.fields.set(key, (node = { key, name, args, set: composite ? createSelectionSet(named.name) : undefined, cond: null, note: 'in an optimistic value' }));
      return !node.set || fill(node.set, seen);
    };
    const fieldOf = (type: string, name: string) => {
      const object = schema.getType(type);
      return isObjectType(object) || isInterfaceType(object) ? object.getFields()[name] : undefined;
    };
    /** What the project reads below a set of a type, selected in it; false when a read there takes a variable argument. */
    const fill = (set: SelectionSet, seen: ReadonlySet<string>): boolean => {
      const type = schema.getType(set.type);
      if (!type) return true;
      // An object inside one of its own type: how deep a query reads it is not known here.
      if (seen.has(set.type)) return false;
      const inner = new Set([...seen, set.type]);
      let carried = true;
      const members = isAbstractType(type) ? schema.getPossibleTypes(type).map((each) => each.name) : [set.type];
      if (isAbstractType(type) && !set.fields.has('__typename')) set.fields.set('__typename', { key: '__typename', name: '__typename', args: [], set: undefined, cond: null, note: 'in an optimistic value' });
      for (const member of members) {
        let target = set;
        if (member !== set.type) {
          target = set.inline.get(member) ?? createSelectionSet(member);
          set.inline.set(member, target);
        }
        // An object with key fields below: what it shows that is not an object (its key fields are selected anyway).
        const keyed = keysOf(member).length > 0;
        const names = new Set<string>();
        for (const { entry } of entriesOf(member)) names.add(entry.includes('(') ? entry.slice(0, entry.indexOf('(')) : entry);
        for (const name of [...names].sort()) {
          const definition = fieldOf(member, name);
          if (!definition || name.startsWith('__')) continue;
          if (keyed && isCompositeType(getNamedType(definition.type))) continue;
          if (definition.args.length) {
            const { sets, varies } = argumentSets(member, name);
            if (varies) carried = false;
            for (const args of sets) carried = select(target, name, args, inner) && carried;
          } else carried = select(target, name, [], inner) && carried;
        }
      }
      return carried;
    };
    const event = this.operation.operation === 'subscription';
    /**
     * A list of objects without key fields and without arguments that an event selects on an
     * object with key fields: written whole, like an optimistic value's (see above). A list of
     * objects with key fields is not: the patch writes its items by key, never the list. An object without
     * key fields is, where queries read it and the event can carry all they read below it.
     */
    const eventValue = (owner: string, field: FieldNode) => {
      if (!event || field.args.length || field.key !== field.name || !field.set || !keysOf(owner).length) return false;
      const definition = fieldOf(owner, field.name);
      if (!definition || definition.args.length) return false;
      const named = schema.getType(getNamedType(definition.type).name);
      if (!named || !isCompositeType(named)) return false;
      const items = isAbstractType(named) ? schema.getPossibleTypes(named).map((each) => each.name) : [named.name];
      if (items.some((item) => keysOf(item).length)) return false;
      return isListType(getNullableType(definition.type)) || (isRead(reads, owner, field.name) && carriesReads(reads, named.name));
    };
    const visit = (set: SelectionSet): void => {
      for (const field of [...set.fields.values()]) {
        if (field.perSet && !field.args.length) {
          // Patched for every set of arguments: what is written, once per literal set the project reads it with.
          set.fields.delete(field.key);
          for (const args of argumentSets(set.type, field.name).sets) {
            const key = `${field.name}_${hash(printArguments(args)).slice(0, 8)}`;
            const node: FieldNode = { ...field, key, args, set: field.set && cloneSet(field.set), perSet: undefined };
            const existing = set.fields.get(key);
            // The mutation's own read of it with these arguments: what is written is selected there too.
            if (existing?.set && node.set) for (const [name, child] of node.set.fields) if (!existing.set.fields.has(name)) existing.set.fields.set(name, child);
            if (!existing) set.fields.set(key, node);
            const target = existing ?? node;
            if (target.set) visit(target.set);
          }
          continue;
        }
        if (field.whole) {
          const definition = fieldOf(set.type, field.name);
          if (definition?.args.length && !field.args.length) {
            // Written for every set of arguments: one read per literal set the project reads it with.
            set.fields.delete(field.key);
            const { sets, varies } = argumentSets(set.type, field.name);
            for (const args of sets) select(set, field.name, args, new Set());
            if (!varies && sets.length) for (const each of set.fields.values()) if (each.name === field.name && each.args.length) this.carriedWhole.add(each);
            continue;
          }
          if (field.set && fill(field.set, new Set())) this.carriedWhole.add(field);
        } else if (eventValue(set.type, field) && fill(field.set!, new Set())) this.carriedWhole.add(field);
        if (field.set) visit(field.set);
      }
      for (const inline of set.inline.values()) visit(inline);
    };
    visit(root);
  }

  /** The objects with key fields a result can hold, by typename (see `LinkResult.entities`). */
  protected entities(root: SelectionSet): LinkResult['entities'] {
    const { schema } = this.host;
    const out: Record<string, { keys: string[]; fields: Set<string>; objects: Set<string> }> = {};
    const event = this.operation.operation === 'subscription' ? eventValues(this.eventReads(), root, this.inlineFragments, this.carriedWhole) : undefined;
    for (const place of event?.unbrought ?? []) this.unbrought.add(place);
    const visit = (set: SelectionSet) => {
      const type = schema.getType(set.type);
      if (!type) return;
      const concrete = isAbstractType(type) ? schema.getPossibleTypes(type).map((each) => each.name) : [type.name];
      for (const name of concrete) {
        const keys = this.host.keyFields?.(name) ?? [];
        const object = objectType(name);
        if (!keys.length || !object) continue;
        const entry = (out[name] ??= { keys: [...keys], fields: new Set(), objects: new Set() });
        for (const field of set.fields.values()) {
          const definition = object.getFields()[field.name];
          if (!definition || field.args.length || field.key !== field.name || field.name.startsWith('__')) continue;
          // A list an optimistic value writes whole, every read below which the result carries (see `optimisticValues`).
          const whole = event ? event.written.has(`${name}.${field.name}`) : this.carriedWhole.has(field);
          const list = isListType(getNullableType(definition.type));
          if (isCompositeType(getNamedType(definition.type)) && list && !whole) continue;
          entry.fields.add(field.name);
          if (event && whole && !list) entry.objects.add(field.name);
        }
      }
    };
    const objectType = (name: string) => {
      const type = schema.getType(name);
      return isObjectType(type) ? type : undefined;
    };
    for (const field of root.fields.values()) if (field.set) walkSelectionSets(field.set, visit);
    for (const fragment of this.inlineFragments.values()) walkSelectionSets(fragment.set, visit);
    const names = Object.keys(out).sort();
    if (!names.length) return undefined;
    return Object.fromEntries(names.map((name) => {
      const { keys, fields, objects } = out[name]!;
      return [name, { keys, fields: [...fields].sort(), ...(objects.size ? { objects: [...objects].sort() } : {}) }];
    }));
  }

  /**
   * Where each merged fragment landed, by printed name: a fragment merged into another
   * merged one landed where that one did, and a fragment with arguments is printed as
   * its specializations.
   */
  protected landings(): Map<string, string[]> {
    const printedAs = (name: string) => {
      const names = [...this.inlineFragments.keys()].filter((printed) => (this.specializedFrom.get(printed) ?? printed) === name);
      return names.length ? names : [name];
    };
    const resolve = (name: string, seen: Set<string>): string[] => {
      if (seen.has(name)) return [];
      seen.add(name);
      return [...(this.mergedRoots.get(name) ?? [])].flatMap((root) =>
        root === this.operation.name ? [root] : this.mergedRoots.has(root) && !this.printedNames.has(root) ? resolve(root, seen) : printedAs(root));
    };
    return new Map([...this.mergedRoots.keys()].map((name) => [name, [...new Set(resolve(name, new Set()))].sort()]));
  }

  /**
   * Object types of every selection set below the root, through the fragments it spreads: a mutation returning one has the
   * query asked again. Not an error type (named `...Error`, without key fields) the query only has as a member of a union or
   * interface (`stateOrError: State | PythonError`): a mutation that returns one failed, which changes no `State`. Nor the
   * types without keys below it. (A query that shows one is asked: the cache goes by the types in the data too.)
   */
  protected typenames(root: SelectionSet): string[] {
    const names = this.allTypenames(root);
    if (this.operation.operation !== 'query') return names;
    const { schema } = this.host;
    const isError = (type: string) => type.endsWith('Error') && !this.host.keyFields?.(type)?.length;
    if (!names.some(isError)) return names;
    const kept = new Set<string>();
    const seen = new Map<SelectionSet, boolean>();
    /** `member`: in a field whose type is a union or interface with members that are no errors. */
    const visit = (set: SelectionSet, member: boolean): void => {
      if (seen.get(set) === false || seen.get(set) === member) return;
      seen.set(set, member);
      for (const field of set.fields.values()) {
        if (!field.set) continue;
        const type = schema.getType(field.set.type);
        const possible = isAbstractType(type) ? schema.getPossibleTypes(type).map(({ name }) => name) : [field.set.type];
        const some = isAbstractType(type) && !possible.every(isError);
        for (const name of possible) if (!some || !isError(name)) kept.add(name);
        visit(field.set, some);
      }
      for (const inline of set.inline.values()) if (!member || !isError(inline.type)) visit(inline, member);
      for (const name of set.spreads.keys()) {
        const fragment = this.inlineFragments.get(name);
        if (fragment && (!member || !isError(fragment.set.type))) visit(fragment.set, member);
      }
    };
    visit(root, false);
    return names.filter((type) => kept.has(type) || !!this.host.keyFields?.(type)?.length);
  }

  private allTypenames(root: SelectionSet): string[] {
    const { schema } = this.host;
    const names = new Set<string>();
    const visit = (set: SelectionSet) => {
      if (set === root) return;
      const type = schema.getType(set.type);
      if (isAbstractType(type)) for (const possible of schema.getPossibleTypes(type)) names.add(possible.name);
      else if (type) names.add(type.name);
    };
    walkSelectionSets(root, visit);
    for (const fragment of this.inlineFragments.values()) walkSelectionSets(fragment.set, visit);
    return [...names].sort();
  }
}
