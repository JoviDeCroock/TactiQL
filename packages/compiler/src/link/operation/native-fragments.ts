/**
 * Fragments kept as fragments of the document, with arguments of their own or specialised by them.
 */
import { visit } from 'graphql';
import { createSelectionSet, walkSelectionSets, type Argument, type ArgValue, type FieldNode, type FragmentIR, type RootIR, type SelectionSet, type SpreadNode } from '../../ir.ts';
import { printArguments } from '../../shared/print.ts';
import { bySite, collectVariables, constant, FIELD_STEP, printed, resolveInclude, spreadKey, substituteArguments, TRUE, usedVariables, variable, visitObjects, type Flat } from '../link-functions.ts';
import { InlinedFragments } from './inlined-fragments.ts';

export abstract class NativeFragments extends InlinedFragments {
  /**
   * A copy of a selection set for the RFC syntax: spreads carry their arguments and
   * every fragment is printed once. Which arguments each fragment declares is settled
   * by `widenNative`, once guards that cannot be passed as they are have widened.
   */
  protected native(set: SelectionSet, root: RootIR, stack: readonly string[], out = createSelectionSet(set.type), merged = false): SelectionSet {
    // Ambient values are operation variables, never fragment arguments.
    const ambient = root.kind === 'fragment' && root.ambient?.length ? this.ambientEnv(root) : undefined;
    for (const [key, original] of set.fields) {
      const include = resolveInclude(original.include, ambient);
      const field = ambient ? { ...original, args: substituteArguments(original.args, ambient), include: include === false ? undefined : include } : original;
      const existing = out.fields.get(key);
      if (existing) {
        this.mergeField(existing, field, root);
        if (field.set && existing.set) this.native(field.set, root, [...stack, FIELD_STEP], existing.set, merged);
        continue;
      }
      const node = { ...field, set: field.set && this.native(field.set, root, [...stack, FIELD_STEP], undefined, merged) };
      if (merged) this.consumerFields.add(node);
      out.fields.set(key, node);
    }
    for (const [type, inner] of set.inline) {
      if (this.mayBe(out.type, type)) out.inline.set(type, this.native(inner, root, stack, out.inline.get(type)));
    }

    for (const spread of bySite(set)) {
      // A part the first part already has all of: spread as one of it (`@defer` would cost a payload for nothing).
      const skipped = spread.defer !== undefined && !!this.skip?.has(spread.defer);
      const child = this.resolve(spread, stack, root);
      if (!child) continue;
      if (this.isMerged(spread, child, undefined, set.type)) {
        this.native(child.set, child, [...stack, child.name], this.mergeTarget(out, child), true);
        continue;
      }
      // Fragments that spread each other on the same object: one flat selection there (see `inline`).
      if (this.sameLevelCycle(child)) {
        this.native(child.set, child, [...stack, child.name], out, merged);
        continue;
      }
      const bindings = this.bindingsOf(spread, child, root);
      const args: Argument[] = [];
      for (const arg of this.linker.argumentsOf(child)) {
        const value = bindings.get(arg.name);
        if (value) args.push({ name: arg.name, value });
      }
      const include = resolveInclude(spread.include, ambient);
      const node: SpreadNode = { ...spread, include: include === false ? undefined : include, bindings: args, ...(skipped ? { defer: undefined } : {}) };
      if (skipped && [...out.spreads.values()].some((other) => other.name === node.name && other.defer === undefined && other.include === node.include &&
        JSON.stringify(other.bindings?.map((binding) => [binding.name, printed(binding.value)])) === JSON.stringify(args.map((binding) => [binding.name, printed(binding.value)])))) continue;
      this.spreadRoots.set(node, root);
      this.nativeOrigins.set(node, { spread, child });
      out.spreads.set(`${spreadKey(node)} ${out.spreads.size}`, node);
      if (!this.nativeFragments.has(child.name)) {
        const copy: FragmentIR = { ...child, arguments: [], set: createSelectionSet(child.on) };
        this.nativeFragments.set(child.name, copy);
        copy.set = this.native(child.set, child, [...stack, child.name]);
      }
    }
    return out;
  }

  /**
   * GraphQL rejects one fragment reaching one object through spreads whose arguments
   * differ, or read variables of the fragments around them (which it cannot compare),
   * wherever those spreads are. Guard arguments that do so widen to \`true\` in every
   * such spread, until none does; values that differ are reported by \`checkMerged\`.
   * Then each fragment declares the arguments its body still uses, and spreads pass
   * only those.
   */
  protected widenNative(nativeSet: SelectionSet): void {
    const memo = new Map<SelectionSet, Flat>();
    const local = (node: SpreadNode, value: ArgValue) => {
      if (this.spreadRoots.get(node)?.kind !== 'fragment') return false;
      const used = new Set<string>();
      collectVariables(value, used);
      return used.size > 0;
    };
    for (let changed = true; changed; ) {
      changed = false;
      visitObjects([{ set: nativeSet, via: undefined }], this.nativeFragments, memo, (object) => {
        const byFragment = new Map<string, SpreadNode[]>();
        for (const { node } of object.spreads) {
          const list = byFragment.get(node.name) ?? [];
          if (!list.includes(node)) list.push(node);
          byFragment.set(node.name, list);
        }
        for (const [name, nodes] of byFragment) {
          if (nodes.length < 2) continue;
          const child = this.fragments.get(name);
          if (!child) continue;
          for (const arg of this.linker.argumentsOf(child)) {
            if (arg.use === 'value') continue;
            const values = nodes.map((node) => node.bindings?.find((binding) => binding.name === arg.name)?.value);
            const texts = new Set(values.map(printed));
            // The same variable of the same fragment is the same value; of two, it may not be.
            const scoped = nodes.some((node, index) => values[index] !== undefined && local(node, values[index]!)) &&
              new Set(nodes.map((node) => this.spreadRoots.get(node))).size > 1;
            if (texts.size < 2 && !scoped) continue;
            for (const node of nodes) {
              const others = (node.bindings ?? []).filter((binding) => binding.name !== arg.name);
              const current = node.bindings?.find((binding) => binding.name === arg.name);
              if (current?.value.kind === 'constant' && current.value.text === 'true') continue;
              node.bindings = [...others, { name: arg.name, value: TRUE }].sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
              changed = true;
            }
          }
        }
      });
    }

    this.specializeNative(nativeSet);

    // A guard widened can leave an argument a fragment passes on unused, and GraphQL
    // rejects unused variables: declare only what the body uses, until that settles.
    // Specializations are the inline document's, which has no fragment arguments.
    const copies = [...this.nativeFragments].filter(([name]) => !this.nativeInlined.has(name));
    const sets: SelectionSet[] = [nativeSet, ...copies.map(([, fragment]) => fragment.set)];
    for (let changed = true; changed; ) {
      changed = false;
      for (const [name, copy] of copies) {
        const used = usedVariables(copy.set);
        const declared = this.linker.argumentsOf(this.fragments.get(name)!).filter((arg) => used.has(arg.name));
        if (declared.length !== copy.arguments.length) changed = true;
        copy.arguments = declared;
      }
      for (const set of sets) {
        walkSelectionSets(set, (inner) => {
          for (const node of inner.spreads.values()) {
            if (this.nativeInlined.has(node.name)) continue;
            const declared = new Set(this.nativeFragments.get(node.name)?.arguments.map((arg) => arg.name));
            const kept = (node.bindings ?? []).filter((binding) => declared.has(binding.name));
            if (kept.length !== node.bindings?.length) {
              node.bindings = kept;
              changed = true;
            }
          }
        });
      }
    }
    // Spreads that now print the same are one.
    for (const set of sets) {
      walkSelectionSets(set, (inner) => {
        const nodes = [...inner.spreads.values()];
        inner.spreads.clear();
        for (const node of nodes) inner.spreads.set(spreadKey(node) + printArguments(node.bindings ?? []), node);
      });
    }
  }
  /**
   * GraphQL compares the arguments of a field, or of a fragment's spreads, that meet in
   * one response object as text, and cannot compare variables of different fragments:
   * `...Child(first: $n)` next to a `...Wrapper(first: $n)` that spreads
   * `...Child(first: $first)` is rejected, although both are `$n`. Values cannot widen
   * like guards, so where they meet like that, the spreads of the operation they came
   * through use the inline document's specializations instead, whose values
   * `checkMerged` has found to agree, until nothing meets like that any more.
   */
  private specializeNative(nativeSet: SelectionSet): void {
    if (this.problems.size) return;
    // A site with keys of its own is in the inline document only (GraphQL rejects one fragment
    // spread on one object with different arguments): the operation's spreads that lead to one use it.
    walkSelectionSets(nativeSet, (inner) => {
      for (const node of [...inner.spreads.values()]) {
        const origin = this.nativeOrigins.get(node);
        if (origin && (this.siteKeys.has(origin.spread) || this.containsKeys(origin.child, new Set()))) this.specializeSpread(node);
      }
    });
    for (let changed = true; changed; ) {
      changed = false;
      const owners = this.nativeOwners(nativeSet);
      const local = (node: FieldNode | SpreadNode, args: readonly Argument[]) => {
        const owner = owners.get(node);
        if (owner === undefined || this.nativeInlined.has(owner)) return false;
        const names = new Set(this.linker.argumentsOf(this.fragments.get(owner)!).map((arg) => arg.name));
        const used = new Set<string>();
        for (const arg of args) collectVariables(arg.value, used);
        return [...used].some((name) => names.has(name));
      };
      const conflict = (a: FieldNode | SpreadNode, aArgs: readonly Argument[], b: FieldNode | SpreadNode, bArgs: readonly Argument[]) =>
        printArguments(aArgs) !== printArguments(bArgs) || ((local(a, aArgs) || local(b, bArgs)) && owners.get(a) !== owners.get(b));

      const replace = new Set<SpreadNode>();
      visitObjects([{ set: nativeSet, via: undefined }], this.nativeFragments, new Map(), (object) => {
        for (const list of object.fields.values()) {
          for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
              const [a, b] = [list[i]!, list[j]!];
              if (this.exclusive(a.parent, b.parent) || !conflict(a.field, a.field.args, b.field, b.field.args)) continue;
              if (a.via) replace.add(a.via);
              if (b.via) replace.add(b.via);
            }
          }
        }
        const byFragment = new Map<string, { node: SpreadNode; via: SpreadNode | undefined }[]>();
        for (const entry of object.spreads) {
          const list = byFragment.get(entry.node.name) ?? [];
          if (!list.some((other) => other.node === entry.node)) list.push(entry);
          byFragment.set(entry.node.name, list);
        }
        for (const list of byFragment.values()) {
          for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
              const [a, b] = [list[i]!, list[j]!];
              if (!conflict(a.node, a.node.bindings ?? [], b.node, b.node.bindings ?? [])) continue;
              replace.add(a.via ?? a.node);
              replace.add(b.via ?? b.node);
            }
          }
        }
      });
      for (const node of replace) if (this.specializeSpread(node)) changed = true;
    }
  }

  /** Whether a fragment spreads, at any depth, a site with keys of its own. */
  private containsKeys(fragment: FragmentIR, seen: Set<FragmentIR>): boolean {
    if (seen.has(fragment)) return false;
    seen.add(fragment);
    let found = false;
    walkSelectionSets(fragment.set, (set) => {
      for (const spread of set.spreads.values()) {
        if (found) return;
        const child = this.host.fragmentOf(spread);
        found = this.siteKeys.has(spread) || (!!child && this.containsKeys(child, seen));
      }
    });
    return found;
  }

  /** The fragment of the native document each field and spread is written in; `undefined` for the operation. */
  private nativeOwners(nativeSet: SelectionSet): Map<FieldNode | SpreadNode, string | undefined> {
    const owners = new Map<FieldNode | SpreadNode, string | undefined>();
    const own = (set: SelectionSet, owner: string | undefined) =>
      walkSelectionSets(set, (inner) => {
        for (const field of inner.fields.values()) owners.set(field, owner);
        for (const node of inner.spreads.values()) owners.set(node, owner);
      });
    own(nativeSet, undefined);
    for (const [name, fragment] of this.nativeFragments) own(fragment.set, name);
    return owners;
  }

  /**
   * Points a spread of the operation (in the native document) at the specialization the
   * inline document has for it, which brings in the specializations it spreads. A
   * fragment without arguments has one specialization under its own name: its body
   * replaces the native one, which, without arguments, selects the same.
   */
  private specializeSpread(node: SpreadNode): boolean {
    const origin = this.nativeOrigins.get(node);
    if (!origin) return false;
    const { spread, child } = origin;
    const bindings = this.bindings.get(spread)!;
    const args = this.linker.argumentsOf(child);
    const signature = JSON.stringify(args.map((arg) => [arg.name, printed(bindings.get(arg.name) ?? arg.default)]));
    const keys = this.siteKeys.get(spread);
    const specialization = this.specializations.get(`${child.name} ${signature}${keys ? ` ${keys.id}` : ''}`);
    if (!specialization) return false;
    this.nativeOrigins.delete(node);
    node.name = specialization.fragment.name;
    node.bindings = undefined;
    this.useInlined(specialization.fragment);
    return true;
  }

  private useInlined(fragment: FragmentIR): void {
    if (this.nativeFragments.get(fragment.name) === fragment) return;
    this.nativeFragments.set(fragment.name, fragment);
    this.nativeInlined.add(fragment.name);
    walkSelectionSets(fragment.set, (inner) => {
      for (const node of inner.spreads.values()) {
        const inlined = this.inlineFragments.get(node.name);
        if (inlined) this.useInlined(inlined);
      }
    });
  }

  /** Leaves out the fragments the native document no longer spreads: GraphQL rejects unused ones. */
  protected pruneNative(nativeSet: SelectionSet): void {
    const reached = new Set<string>();
    const visit = (set: SelectionSet) =>
      walkSelectionSets(set, (inner) => {
        for (const node of inner.spreads.values()) {
          if (reached.has(node.name)) continue;
          reached.add(node.name);
          const fragment = this.nativeFragments.get(node.name);
          if (fragment) visit(fragment.set);
        }
      });
    visit(nativeSet);
    for (const name of [...this.nativeFragments.keys()]) {
      if (reached.has(name)) continue;
      this.nativeFragments.delete(name);
      this.nativeInlined.delete(name);
    }
  }
}
