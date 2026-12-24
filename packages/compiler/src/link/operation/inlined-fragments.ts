/**
 * Fragments inlined into the document: merged fields, keys before parts, specialised names.
 */
import { isAbstractType, isObjectType } from 'graphql';
import { codes } from '../../diagnostics/diagnostics.ts';
import { createSelectionSet, walkSelectionSets, type ArgValue, type FieldNode, type FragmentIR, type RootIR, type SelectionSet, type SpreadNode } from '../../ir.ts';
import { printArguments } from '../../shared/print.ts';
import { bySite, collectVariables, FIELD_STEP, hash, keyRecipeHelp, printed, resolveInclude, spreadKey, substitute, substituteArguments, visitObjects, type Env, type Flat, type Keys, type ReachedField, type Specialization } from '../link-functions.ts';
import { BoundValues } from './bound-values.ts';

export abstract class InlinedFragments extends BoundValues {
  /**
   * A copy of a selection set with fragment arguments compiled away: `env` holds the
   * values of the root fragment's arguments. Spreads point at specializations of their
   * fragment, one per distinct set of argument values. Consumer fragments are merged
   * into `out` instead (see `isMerged`).
   */
  protected inline(
    set: SelectionSet,
    root: RootIR,
    env: Env | undefined,
    stack: readonly string[],
    out = createSelectionSet(set.type),
    seen = new Map<string, { values: string; spread: SpreadNode; env: Env; root: RootIR }>(),
    merged = false,
    keys?: Keys,
  ): SelectionSet {
    for (const [original, field] of set.fields) {
      const include = resolveInclude(field.include, env);
      if (include === false) continue;
      const args = substituteArguments(field.args, env);
      // Under a site with keys of its own, a field whose key depends on the values passed has its alias there.
      const alias = keys && root.kind === 'fragment' && this.linker.dependsOnArguments(field, root) ? keys.renames.get(original) : undefined;
      const key = alias ?? original;
      const existing = out.fields.get(key);
      if (existing) {
        if (args.length < field.args.length && this.readsUnknown(field, env)) this.unknownFields.add(existing);
        this.mergeField(existing, { ...field, key, args, include }, root);
        if (field.set && existing.set) this.inline(field.set, root, env, [...stack, FIELD_STEP], existing.set, undefined, merged, keys);
        continue;
      }
      const node = { ...field, key, args, include, set: field.set && this.inline(field.set, root, env, [...stack, FIELD_STEP], undefined, undefined, merged, keys) };
      if (args.length < field.args.length && this.readsUnknown(field, env)) this.unknownFields.add(node);
      if (alias) node.note = keys!.note;
      if (merged) this.consumerFields.add(node);
      out.fields.set(key, node);
    }
    for (const [type, inner] of set.inline) {
      if (this.mayBe(out.type, type)) out.inline.set(type, this.inline(inner, root, env, stack, out.inline.get(type), undefined, false, keys));
    }

    for (const spread of bySite(set)) {
      // A part the first part already has all of: spread as one of it (`@defer` would cost a payload for nothing).
      const skipped = spread.defer !== undefined && !!this.skip?.has(spread.defer);
      const child = this.resolve(spread, stack, root);
      if (!child) continue;
      if (this.isMerged(spread, child, env, set.type)) {
        this.mergedNames.add(child.name);
        const roots = this.mergedRoots.get(child.name) ?? new Set<string>();
        this.mergedRoots.set(child.name, roots.add(root.name));
        const ambient = this.ambientEnv(child);
        if (ambient.size && !this.envs.has(child.name)) this.envs.set(child.name, { signature: '', env: ambient });
        this.inline(child.set, child, ambient, [...stack, child.name], this.mergeTarget(out, child), seen, true);
        continue;
      }
      // A fragment that selects nothing (a helper that hands its parameters back, `({ viewer, todos })`)
      // adds only what every selection prints anyway: left out, as the same object written in place.
      if (this.selectsNothing(child, new Set())) continue;
      this.printedNames.add(child.name);
      const args = this.linker.argumentsOf(child);
      const bindings = this.bindingsOf(spread, child, root);
      const childEnv = new Map<string, ArgValue | undefined>();
      for (const arg of args) {
        const bound = bindings.get(arg.name);
        childEnv.set(arg.name, (bound && substitute(bound, env)) ?? arg.default);
      }
      // Ambient values are the operation's own variables, whoever spreads the fragment.
      for (const [name, value] of this.ambientEnv(child)) childEnv.set(name, value);
      const unknown = new Set([...this.unknownBound.get(spread) ?? [], ...(env && this.unknownEnvs.get(env)) ?? []]);
      if (unknown.size) {
        // Missing here, or passed on from an argument missing around it.
        for (const arg of args) {
          const bound = bindings.get(arg.name);
          const used = new Set<string>();
          if (bound) collectVariables(bound, used);
          if ([...used].some((name) => unknown.has(name))) this.unknownBound.set(spread, (this.unknownBound.get(spread) ?? new Set()).add(arg.name));
        }
        const missing = this.unknownBound.get(spread);
        if (missing?.size) this.unknownEnvs.set(childEnv, missing);
      }
      // Fragments that spread each other on the same object: one flat selection there, not a spread of each.
      if (this.sameLevelCycle(child)) {
        this.inline(child.set, child, childEnv, [...stack, child.name], out, seen, merged, keys);
        continue;
      }
      const childKeys = this.keysOf(spread, child, root, keys);
      // A site with keys of its own reads under them: it cannot conflict with the other sites.
      if (!childKeys) this.checkConflict(seen, spread, child, childEnv, root);

      const include = resolveInclude(spread.include, env);
      if (include === false) continue;
      // Spreads get their final names once every specialization is known; until then
      // they carry an id that cannot clash with a fragment name.
      const signature = JSON.stringify(args.map((arg) => [arg.name, printed(childEnv.get(arg.name))]));
      const known = this.envs.get(child.name);
      if (known === undefined) this.envs.set(child.name, { signature, env: childEnv });
      else if (known && known.signature !== signature) this.envs.set(child.name, null);
      const id = `${child.name} ${signature}${childKeys ? ` ${childKeys.id}` : ''}`;
      let specialization = this.specializations.get(id);
      if (!specialization) {
        const fragment: FragmentIR = { ...child, arguments: [], set: createSelectionSet(child.on) };
        specialization = { child, signature, env: childEnv, fragment, uses: [], ...(childKeys ? { keys: childKeys } : {}) };
        this.specializations.set(id, specialization);
        fragment.set = this.inline(child.set, child, childEnv, [...stack, child.name], undefined, undefined, false, childKeys);
      }
      const node: SpreadNode = { ...spread, name: id, include, bindings: undefined, ...(skipped ? { defer: undefined } : {}) };
      if (childKeys) this.keyedNodes.add(node);
      this.originals.set(node, spread);
      this.spreadRoots.set(node, root);
      specialization.uses.push({ set: out, node });
      out.spreads.set(spreadKey(node), node);
    }
    return out;
  }

  /**
   * Whether a fragment spreads itself again on the same object, through fragments spread there (not under a field):
   * functions that hand each other the same object (`first(todo)` -> `second(todo)` -> `first(todo)`). Their fields are one
   * flat selection; a cycle through a field (a component rendering its own kind below) is TACTIQL2002 (see `resolve`).
   */
  protected sameLevelCycle(fragment: FragmentIR): boolean {
    const known = this.sameLevel.get(fragment.name);
    if (known !== undefined) return known;
    const seen = new Set<string>();
    let found = false;
    const walk = (set: SelectionSet) => {
      for (const inner of set.inline.values()) walk(inner);
      for (const spread of set.spreads.values()) {
        if (found) return;
        if (spread.name === fragment.name) {
          found = true;
          return;
        }
        if (seen.has(spread.name)) continue;
        seen.add(spread.name);
        const child = this.host.fragmentOf(spread);
        if (child) walk(child.set);
      }
    };
    walk(fragment.set);
    this.sameLevel.set(fragment.name, found);
    return found;
  }

  /** Whether a fragment selects no field, at any depth of what it spreads, and takes no argument or value of its own. */
  private selectsNothing(fragment: FragmentIR, seen: Set<string>): boolean {
    const known = this.empty.get(fragment);
    if (known !== undefined) return known;
    if (seen.has(fragment.name)) return false;
    seen.add(fragment.name);
    const { set } = fragment;
    const empty = !set.fields.size && !set.inline.size && !fragment.ambient?.length && !this.linker.argumentsOf(fragment).length &&
      [...set.spreads.values()].every((spread) => {
        const child = this.host.fragmentOf(spread);
        return !!child && spread.include === undefined && this.selectsNothing(child, seen);
      });
    this.empty.set(fragment, empty);
    return empty;
  }

  /**
   * Whether a spread's fragment is merged into the set it is spread on rather than
   * printed: a consumer fragment, which is the compiler's own bookkeeping of what a
   * call reads of a function's query, not a component's, or what a callback reads of
   * the data it is called with, spread where it is called (on a set of its own type).
   * Spread unconditionally (the compiler spreads them so) and without arguments, its
   * fields land in the same response object either way. Merged, any number of callers
   * make one selection, and one that reads what is already selected leaves the document
   * as it is.
   */
  protected isMerged(spread: SpreadNode, child: FragmentIR, env: Env | undefined, type: string): boolean {
    // (A part of the response is a spread: its fields come later.)
    if (spread.defer !== undefined) return false;
    const bookkeeping = child.consumer !== undefined || (spread.merge === true && child.on === type);
    return bookkeeping && resolveInclude(spread.include, env) === undefined && !this.linker.argumentsOf(child).length;
  }

  /**
   * The key fields of each type a part (`<Later>`, a spread with `@defer`) selects inline fragments
   * on, outside the part, where it is spread on a union or an interface without keys of its own
   * (`result { ... on Todo { id } ... on User { id } ...Result @defer }`): an object's keys come with
   * the first part. On a type with keys, `withKeys` (print.ts) selects them already.
   */
  protected keysBeforeParts(root: SelectionSet, fragments: ReadonlyMap<string, FragmentIR>): void {
    const keysOf = (type: string) => this.host.keyFields?.(type) ?? [];
    // The types a set selects inline fragments on, through spreads that come with it.
    const typesOf = (set: SelectionSet, seen: ReadonlySet<string>, out: Set<string>): void => {
      for (const [type, inline] of set.inline) {
        out.add(type);
        typesOf(inline, seen, out);
      }
      for (const spread of set.spreads.values()) {
        const fragment = spread.defer === undefined && !seen.has(spread.name) ? fragments.get(spread.name) : undefined;
        if (!fragment) continue;
        out.add(fragment.on);
        typesOf(fragment.set, new Set([...seen, spread.name]), out);
      }
    };
    walkSelectionSets(root, (set) => {
      if (keysOf(set.type).length) return;
      for (const spread of set.spreads.values()) {
        const fragment = spread.defer !== undefined ? fragments.get(spread.name) : undefined;
        if (!fragment) continue;
        const types = new Set([fragment.on]);
        typesOf(fragment.set, new Set([spread.name]), types);
        for (const type of types) {
          const keys = type === set.type ? [] : keysOf(type);
          if (!keys.length) continue;
          let inline = set.inline.get(type);
          if (!inline) set.inline.set(type, (inline = { type, fields: new Map(), inline: new Map(), spreads: new Map() }));
          for (const key of keys) if (!inline.fields.has(key)) inline.fields.set(key, { key, name: key, args: [], set: undefined, cond: null });
        }
      }
    });
  }

  /**
   * Leaves out what a hook's caller reads when a fragment spread beside it already
   * selects it, always and with the same arguments: the response holds it either way,
   * and a caller that reads what the query fetches leaves the document as it is.
   * Only sets whose variables are the operation's are looked at, and only fragments
   * without arguments of their own cover.
   */
  protected dropSelected(root: SelectionSet, fragments: ReadonlyMap<string, FragmentIR>): void {
    const selects = (set: SelectionSet, field: FieldNode, seen: Set<string>): boolean => {
      const own = set.fields.get(field.key);
      if (own && own.include === undefined && own.name === field.name && printArguments(own.args) === printArguments(field.args) &&
          (!field.set || (own.set && covers(own.set, field.set, seen)))) {
        return true;
      }
      return [...set.spreads.values()].some((spread) => {
        const fragment = spread.include === undefined && spread.defer === undefined && !seen.has(spread.name) ? fragments.get(spread.name) : undefined;
        if (!fragment || fragment.on !== set.type || fragment.arguments.length || spread.bindings?.length) return false;
        return selects(fragment.set, field, new Set([...seen, spread.name]));
      });
    };
    const covers = (set: SelectionSet, wanted: SelectionSet, seen: Set<string>): boolean =>
      !wanted.inline.size && !wanted.spreads.size && [...wanted.fields.values()].every((field) => selects(set, field, seen));
    walkSelectionSets(root, (set) => {
      for (const [key, field] of set.fields) {
        if (!this.consumerFields.has(field)) continue;
        const others = { ...set, fields: new Map([...set.fields].filter(([other]) => other !== key)) };
        if (selects(others, field, new Set())) set.fields.delete(key);
      }
    });
  }

  /** A field read again into a set that selects it: one selection, included whenever either is. */
  protected mergeField(existing: FieldNode, field: FieldNode, root: RootIR): void {
    if (existing.name !== field.name || printArguments(existing.args) !== printArguments(field.args)) {
      this.problem(codes.argumentConflict,
        `${root.name} reads ${field.name}${printArguments(field.args)} where ${existing.name}${printArguments(existing.args)} is read under the ` +
        `same response key "${existing.key}": one would overwrite the other. Read one of them from its own query.`,
        { file: root.file, start: root.start, end: root.end }, {
          recipe: 'own-query',
          help: `Read ${existing.name}${printArguments(existing.args)} or ${field.name}${printArguments(field.args)} in a component that starts its own query.`,
        });
      return;
    }
    if (existing.include !== field.include) existing.include = undefined;
    existing.note ??= field.note;
  }

  /**
   * Names each specialization after its fragment and a hash of its argument values.
   * The hash is cut to 8 characters, longer where that is needed to tell two
   * specializations apart, so names never depend on the order fragments were linked in.
   */
  protected nameSpecializations(): void {
    // A site with keys of its own is another specialization for the same values (unkeyed ones are named as before).
    const all = [...this.specializations.values()].map((specialization) =>
      ({ specialization, hash: hash(specialization.signature + (specialization.keys ? ` ${specialization.keys.id}` : '')) }));
    all.sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
    const taken = new Set([...this.fragments.keys()]);
    const named = new Map<Specialization, string>();
    for (const { specialization, hash: full } of all) {
      const { child } = specialization;
      if (!this.linker.argumentsOf(child).length) {
        named.set(specialization, child.name);
        continue;
      }
      const siblings = all.filter((other) => other.specialization.child === child && other.specialization !== specialization);
      let length = 8;
      const clashes = (name: string) =>
        taken.has(name) || siblings.some((other) => other.hash.slice(0, length) === full.slice(0, length));
      while (length < full.length && clashes(`${child.name}_${full.slice(0, length)}`)) length++;
      const name = `${child.name}_${full.slice(0, length)}`;
      taken.add(name);
      named.set(specialization, name);
    }

    const sets = new Set<SelectionSet>();
    for (const [specialization, name] of named) {
      specialization.fragment.name = name;
      this.specializedFrom.set(name, specialization.child.name);
      this.inlineFragments.set(name, specialization.fragment);
      for (const { set, node } of specialization.uses) {
        node.name = name;
        sets.add(set);
      }
    }
    for (const set of sets) {
      const spreads = [...set.spreads.values()];
      set.spreads.clear();
      for (const node of spreads) set.spreads.set(spreadKey(node), node);
    }
  }

  /**
   * Fields of one response object must agree on their arguments, however they got
   * there: two wrappers can pass different values to the same child fragment. Each
   * root's selections are checked, comparing what came through different spreads of
   * that root (what came through one spread is checked in that fragment).
   */
  protected checkMerged(inlineSet: SelectionSet): void {
    const memo = new Map<SelectionSet, Flat>();
    const roots: [SelectionSet, RootIR][] = [[inlineSet, this.operation]];
    for (const specialization of this.specializations.values()) roots.push([specialization.fragment.set, specialization.child]);
    for (const [set, root] of roots) {
      visitObjects([{ set, via: undefined }], this.inlineFragments, memo, (object) => {
        for (const list of object.fields.values()) this.checkField(list, root);
      });
    }
  }

  private checkField(list: readonly ReachedField[], root: RootIR): void {
    const printedArgs = (reached: ReachedField) => printArguments(reached.field.args);
    const origin = (via: SpreadNode | undefined) => via && this.specializedFrom.get(via.name);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const [a, b] = [list[i]!, list[j]!];
        if (a.via === b.via || printedArgs(a) === printedArgs(b) || this.exclusive(a.parent, b.parent)) continue;
        if (this.unknownFields.has(a.field) || this.unknownFields.has(b.field)) continue;
        // Spreads of one fragment side by side are reported by `checkConflict` (which leaves out those with keys of their own).
        if (origin(a.via) !== undefined && origin(a.via) === origin(b.via) && !this.keyedNodes.has(a.via!) && !this.keyedNodes.has(b.via!)) continue;
        const [first, second] = (a.via?.start ?? -1) <= (b.via?.start ?? -1) ? [a, b] : [b, a];
        // The component a spread is of, as the source names it.
        const label = (via: SpreadNode) => {
          const original = this.originals.get(via);
          const fragment = original && this.host.fragmentOf(original);
          return fragment ? this.linker.nameOf(fragment) : origin(via) ?? via.name;
        };
        const describe = (reached: ReachedField) =>
          reached.via
            ? `through ${label(reached.via)} (${this.host.position(root.file, reached.via.start)})`
            : `by ${root.name} itself`;
        const field = `${first.field.name}${printedArgs(first)}`;
        const other = `${second.field.name}${printedArgs(second)}`;
        const read = (reached: ReachedField, text: string) =>
          `  ${text} ${reached.via ? `through ${label(reached.via)}, at ${this.host.position(root.file, reached.via.start)}` : `in ${root.name} itself`}`;
        const where = this.variablesOf([...first.field.args, ...second.field.args]);
        // Read in the components spread here (not deeper): they can be handed the value instead.
        const direct = [first, second].every((reached) => !reached.via || this.readsDirectly(reached));
        const lift = direct && [first, second].every((reached) => reached.via && this.originals.has(reached.via))
          ? this.liftRecipe(first.field.name, [first, second].map((reached) => ({
            position: this.host.position(root.file, reached.via!.start),
            data: this.dataText(root, this.originals.get(reached.via!)!),
            args: reached.field.args,
          })))
          : [];
        const help = [
          ...lift,
          `${lift.length ? 'Or read' : 'Read'} ${first.field.name} with the same arguments on both paths:`,
          read(first, field),
          read(second, other),
          ...(where.length ? [`  where ${where.join(', ')}`] : []),
          direct ? 'Or move one of them to a component that starts its own query.' : 'Or give one of them its own query: render it from a component that starts one.',
        ];
        const refusal = second.via ? this.refusalOf(this.spreadRoots.get(second.via) ?? root, this.originals.get(second.via)) : undefined;
        if (refusal) help.push(keyRecipeHelp(refusal.cause));
        this.problem(codes.argumentConflict,
          `The same object gets ${field} ${describe(first)} and ${other} ${describe(second)}: one field cannot be read with ` +
          `two sets of arguments${this.refusalText(refusal)}. Pass the same values, or move one of them to its own query.`,
          second.via && { file: root.file, start: second.via.start, end: second.via.end },
          { related: first.via && [{ file: root.file, start: first.via.start, end: first.via.end, message: `the other read: ${field}` }], help: help.join('\n'), recipe: 'same-values' });
        return;
      }
    }
  }

  /** Whether a field reached through a spread is read by the spread's own component, not one it renders. */
  private readsDirectly(reached: ReachedField): boolean {
    const fragment = reached.via && this.inlineFragments.get(reached.via.name);
    if (!fragment) return false;
    let found = false;
    walkSelectionSets(fragment.set, (set) => {
      for (const field of set.fields.values()) if (field === reached.field) found = true;
    });
    return found;
  }

  /**
   * Where a merged consumer fragment's fields go: into the set itself, or, when the
   * fragment is on a narrower type than the set (a context of `User` provided a search
   * result narrowed to one, `result.__typename === 'User' && <Person value={result}>`),
   * under `... on User`, as a fragment spread there would apply.
   */
  protected mergeTarget(out: SelectionSet, child: FragmentIR): SelectionSet {
    if (child.on === out.type || !this.mayBe(out.type, child.on)) return out;
    const possible = (name: string) => {
      const type = this.host.schema.getType(name);
      return isAbstractType(type) ? this.host.schema.getPossibleTypes(type).map((object) => object.name) : [name];
    };
    const covered = new Set(possible(child.on));
    if (possible(out.type).every((name) => covered.has(name))) return out;
    let inline = out.inline.get(child.on);
    if (!inline) out.inline.set(child.on, (inline = createSelectionSet(child.on)));
    return inline;
  }

  /**
   * Whether an object of type `a` may be of type `b`. A consumer fragment merged into the
   * selection of one root holds what readers read under every type its definition returns
   * (`[query.todo(...), query.viewer]`, `mine ? query.todo(...) : query.viewer`): the
   * inline fragments of the other types can never match there, and are left out.
   */
  protected mayBe(a: string, b: string): boolean {
    if (a === b) return true;
    const possible = (name: string) => {
      const type = this.host.schema.getType(name);
      return isAbstractType(type) ? this.host.schema.getPossibleTypes(type).map((object) => object.name) : [name];
    };
    const of = new Set(possible(a));
    return possible(b).some((name) => of.has(name));
  }

  /** Two object types never describe the same object. */
  protected exclusive(a: string, b: string): boolean {
    if (a === b) return false;
    const [typeA, typeB] = [this.host.schema.getType(a), this.host.schema.getType(b)];
    return isObjectType(typeA) && isObjectType(typeB);
  }
}
