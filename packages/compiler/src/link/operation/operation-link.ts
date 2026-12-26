/**
 * Linking one operation (`Linker.link`): the fragments it spreads, resolved into the
 * documents it is sent as (inline and native), with what the cache needs selected and the
 * problems found on the way. Moved from link.ts unchanged; `Linker` there makes one per
 * operation.
 */
import { getNamedType, getNullableType, isInterfaceType, isListType, isObjectType } from 'graphql';
import { directiveVariables } from '../../schema/directives.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { createSelectionSet, type FieldNode, type FragmentIR, type OperationIR, type SelectionSet, type VariableDef } from '../../ir.ts';
import { printArguments, printFragment, printOperation } from '../../shared/print.ts';
import { byKey, cloneSet, hasNote, renameIn, replayable, usedVariables } from '../link-functions.ts';
import { lazySpreads } from '../lazy-code.ts';
import type { DerivedRoute, LinkResult } from '../link.ts';
import { NativeFragments } from './native-fragments.ts';

export class OperationLink extends NativeFragments {
  run(): LinkResult {
    const operation = this.operation;
    this.checkProviders(operation.set, operation, [], []);
    this.checkWrites(operation.set, operation, [], []);
    const inlineSet = this.inline(operation.set, operation, undefined, []);
    this.nameSpecializations();
    this.checkMerged(inlineSet);
    this.dropSelected(inlineSet, this.inlineFragments);
    for (const fragment of this.inlineFragments.values()) this.dropSelected(fragment.set, this.inlineFragments);
    for (const set of [inlineSet, ...[...this.inlineFragments.values()].map((fragment) => fragment.set)]) this.keysBeforeParts(set, this.inlineFragments);
    let nativeSet: SelectionSet | undefined;
    if (this.mode === 'native') {
      nativeSet = this.native(operation.set, operation, []);
      this.widenNative(nativeSet);
      this.pruneNative(nativeSet);
      // Native fragments may read their own arguments, which are not the operation's.
      this.dropSelected(nativeSet, this.nativeFragments);
      for (const set of [nativeSet, ...[...this.nativeFragments.values()].map((fragment) => fragment.set)]) this.keysBeforeParts(set, this.nativeFragments);
    }

    // Folding constant guards can leave a variable unused, which GraphQL rejects.
    const inlineUsed = usedVariables(inlineSet);
    for (const fragment of this.inlineFragments.values()) usedVariables(fragment.set, inlineUsed);
    const nativeUsed = nativeSet && usedVariables(nativeSet);
    // Specializations in the native document use the operation's variables directly.
    for (const name of this.nativeInlined) usedVariables(this.nativeFragments.get(name)!.set, nativeUsed);
    // So do the ambient values of fragments (see `ambientEnv`).
    if (nativeUsed) {
      const ambient = new Set(this.variables.flatMap((v) => (v.ambient ? [v.name] : [])));
      for (const fragment of this.nativeFragments.values()) for (const name of usedVariables(fragment.set)) if (ambient.has(name)) nativeUsed.add(name);
    }
    const variables = this.variables.filter((v) => inlineUsed.has(v.name) || nativeUsed?.has(v.name));
    const routes = operation.operation === 'query' && !operation.derived && !operation.route ? this.derivedRoutes(inlineSet, variables) : [];

    // A mutation's result and a subscription's events are written over what is on screen:
    // they select the objects a payload leads to, and what other queries show of them.
    let noted = false;
    if (operation.operation !== 'query') {
      this.optimisticValues(inlineSet);
      if (nativeSet) this.optimisticValues(nativeSet);
      noted = this.forTheCache(inlineSet, this.inlineFragments);
      if (nativeSet) this.forTheCache(nativeSet, this.nativeFragments);
      // The lists an event carries for other queries are filled as the ones it selects itself.
      if (operation.operation === 'subscription') {
        this.optimisticValues(inlineSet);
        if (nativeSet) this.optimisticValues(nativeSet);
      }
    }
    // A first page that comes with its parent is noted where it is selected (`startPages(issue, ...)`).
    noted ||= hasNote(inlineSet) || [...this.inlineFragments.values()].some((fragment) => hasNote(fragment.set));

    // The config's operation directives: their variables are named so that none is one of the operation's own.
    const list = this.host.operationDirectives ?? [];
    const directiveVars = directiveVariables(list, operation.operation, this.variables.map((v) => v.name));
    const directives = list.some((directive) => directive.on.includes(operation.operation)) ? { list, variables: directiveVars } : undefined;
    const options = { keyFields: this.host.keyFields?.bind(this.host), keyFragments: this.host.keyFragments?.bind(this.host), directives };
    const print = (set: SelectionSet, used: Set<string>, fragments: Map<string, FragmentIR>, notes = false) =>
      [
        printOperation({ ...operation, set, variables: variables.filter((v) => used.has(v.name)) }, { ...options, notes }),
        ...byKey(fragments).map((fragment) => printFragment(fragment, { ...options, notes })),
      ].join('\n\n') + '\n';
    const document = print(inlineSet, inlineUsed, this.inlineFragments);
    const native = nativeSet && print(nativeSet, nativeUsed!, this.nativeFragments);

    const named = this.problems.size ? undefined : this.validate(document, false);
    const nativeNamed = this.problems.size || native === undefined ? undefined : this.validate(native, true);

    return {
      sharedReads: this.sharedReads,
      document,
      native,
      ...(named || nativeNamed ? {
        named: { document: named?.document ?? document, native: nativeNamed?.document ?? native, names: { ...named?.names, ...nativeNamed?.names } },
      } : {}),
      variables,
      ...(directiveVars.length ? { directiveVariables: directiveVars } : {}),
      fragments: byKey(this.fragments),
      failedModules: [...this.failedModules].sort(),
      leftOut: [...this.leftOut].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.file < b.file ? -1 : 1)),
      merged: [...this.mergedNames].filter((name) => !this.printedNames.has(name)).sort(),
      mergedInto: this.landings(),
      bindings: new Map([...this.envs].flatMap(([name, known]) => (known ? [[name, known.env] as const] : []))),
      specialized: new Map([...this.specializations.values()].flatMap(({ child, env, fragment, keys }) =>
        this.linker.argumentsOf(child).length
          ? [[fragment.name, { fragment: child.name, env, ...(keys ? { keys: Object.fromEntries([...keys.renames].sort(([a], [b]) => (a < b ? -1 : 1))), site: keys.site } : {}) }] as const]
          : [])),
      typenames: this.typenames(inlineSet),
      entities: operation.operation === 'query' ? undefined : this.entities(inlineSet),
      ...(this.unbrought.size ? { unbrought: [...this.unbrought].sort() } : {}),
      annotated: noted ? print(inlineSet, inlineUsed, this.inlineFragments, true) : undefined,
      routes,
      lazy: operation.operation === 'query' && !this.problems.size ? lazySpreads(inlineSet, {
        fragments: this.inlineFragments, originals: this.originals, roots: this.spreadRoots,
        oneReader: new Set([...this.fragments.values()].flatMap((fragment) => (fragment.consumer === undefined ? [] : [`${fragment.file}:${fragment.start}`]))).size === 1,
        isList: (on, name) => {
          const type = this.host.schema.getType(on);
          const field = isObjectType(type) || isInterfaceType(type) ? type.getFields()[name] : undefined;
          return !!field && isListType(getNullableType(field.type));
        },
      }) : [],
      problems: [...this.problems.values()],
    };
  }

  /**
   * The routes of the nested feeds without a key lookup whose page one this query selects
   * (a field noted `first page of`, see `OperationIR.derived`): the path from the root to
   * the set that field is in, replayed by a pages operation of its own, with the same fields
   * and arguments (aliases as here) and what the feed's page function reads of the entity
   * at the end. A path is replayed when it can be: fields that are not lists, not under
   * `@include` or `@skip`, a type condition only on the entity itself, and arguments that
   * are literals or variables of this operation. Otherwise TACTIQL1165 names the hop.
   * Identical routes share one pages operation.
   */
  private derivedRoutes(root: SelectionSet, sent: readonly VariableDef[]): DerivedRoute[] {
    const operation = this.operation;
    const schema = this.host.schema;
    interface Hop { field: FieldNode; on: string; narrowed: string | undefined; guarded: boolean }
    const found: { feed: OperationIR; hops: Hop[]; guarded: boolean }[] = [];
    const walk = (set: SelectionSet, hops: Hop[], narrowed: string | undefined, guarded: boolean, stack: readonly string[]) => {
      for (const field of set.fields.values()) {
        const feed = field.firstPageOf;
        if (feed?.derived) {
          const same = found.findIndex((other) => other.feed === feed && other.hops.length === hops.length && other.hops.every((hop, index) => hop.field === hops[index]!.field));
          if (same < 0) found.push({ feed, hops, guarded });
          // The same field again, by a fragment also spread without a condition: always asked, so that way is replayed.
          else if (!guarded && !hops.some((hop) => hop.guarded)) found[same] = { feed, hops, guarded };
        }
        if (field.set) walk(field.set, [...hops, { field, on: set.type, narrowed, guarded: guarded || field.include !== undefined }], undefined, false, stack);
      }
      for (const [type, inner] of set.inline) walk(inner, hops, type, guarded, stack);
      for (const spread of set.spreads.values()) {
        const fragment = this.inlineFragments.get(spread.name);
        if (!fragment || stack.includes(fragment.name)) continue;
        walk(fragment.set, hops, fragment.on !== set.type ? fragment.on : narrowed, guarded || spread.include !== undefined, [...stack, fragment.name]);
      }
    };
    walk(root, [], undefined, false, []);
    if (!found.length) return [];

    const queryType = schema.getQueryType()!;
    const typeOf = (on: string, name: string) => {
      const type = schema.getType(on);
      return type && (isObjectType(type) || isInterfaceType(type)) ? type.getFields()[name]?.type : undefined;
    };
    const variableNames = new Set(sent.map((v) => v.name));
    const routes: DerivedRoute[] = [];
    const byDocument = new Map<string, OperationIR>();
    /** The fields of each pages operation's path, which say why they are there once it is named. */
    const stepsOf = new Map<OperationIR, FieldNode[]>();
    const base = operation.name.replace(/Query$/, '');
    for (const { feed, hops, guarded } of found) {
      const type = feed.derived!.entity.type;
      const last = hops.at(-1);
      const lastType = last ? getNamedType(typeOf(last.on, last.field.name)!).name : queryType.name;
      const printedPath = (hops.map((hop) => `${hop.field.name}${printArguments(hop.field.args)}`).join('.') || '(the query root)') +
        (lastType !== type ? ` on ${type}` : '');
      // Why the path cannot be replayed, at the first hop that says so.
      let why: string | undefined;
      for (const [index, hop] of hops.entries()) {
        const at = `${hops.slice(0, index + 1).map((each) => each.field.name).join('.')}`;
        const fieldType = typeOf(hop.on, hop.field.name);
        if (hop.guarded) why = `${at} is under @include or @skip, so the request may not have read it`;
        else if (hop.narrowed) why = `${at} is read under a type condition (... on ${hop.narrowed}) before the entity`;
        else if (fieldType && isListType(getNullableType(fieldType))) why = `${at} is a list, so the path does not say which item the entity is`;
        else {
          const bad = hop.field.args.find((arg) => !replayable(arg.value, variableNames));
          if (bad) why = `the argument ${bad.name} of ${at} is not a literal or a variable of ${operation.name}`;
        }
        if (why) break;
      }
      if (!why && guarded) why = `the ${type} at ${printedPath} is read under @include or @skip, so the request may not have read it`;
      if (why) {
        this.problem(codes.nestedNoRefetchPath,
          `Later pages of this list are read from ${type} again, and ${operation.name} reaches it by a path the compiler cannot replay: ${why}. ` +
          feed.derived!.advice,
          { file: feed.file, start: feed.start, end: feed.end },
          { related: [{ file: operation.file, start: operation.start, end: operation.end, message: `${operation.name} reaches the ${type} by ${printedPath}` }], recipe: 'config-refetch' });
        continue;
      }
      // The pages operation: the feed's own variables, and those of this operation the path reads.
      const variables: VariableDef[] = [...feed.variables];
      const taken = new Set(variables.map((v) => v.name));
      const bind: Record<string, string> = {};
      const renamed = new Map<string, string>();
      const rename = (name: string): string => {
        let own = renamed.get(name);
        if (own) return own;
        own = name;
        while (taken.has(own)) own = `${own}_`;
        taken.add(own);
        renamed.set(name, own);
        bind[own] = name;
        const def = sent.find((v) => v.name === name)!;
        variables.push({ name: own, type: def.type, expr: `$${name} of ${operation.name}`,...(def.default !== undefined ? { default: def.default } : {}) });
        return own;
      };
      const top = createSelectionSet(queryType.name);
      let set = top;
      const steps: FieldNode[] = [];
      for (const hop of hops) {
        const named = getNamedType(typeOf(hop.on, hop.field.name)!);
        const node: FieldNode = { key: hop.field.key, name: hop.field.name, args: hop.field.args.map((arg) => ({ name: arg.name, value: renameIn(arg.value, rename) })), set: createSelectionSet(named.name), cond: null };
        set.fields.set(node.key, node);
        steps.push(node);
        set = node.set!;
      }
      // The entity's own selection, under a type condition when the path's field returns an abstract type.
      const entity = cloneSet(feed.derived!.entity);
      if (set.type === entity.type) Object.assign(set, { fields: entity.fields, inline: entity.inline, spreads: entity.spreads });
      else set.inline.set(entity.type, entity);
      const pages: OperationIR = {
        ...feed,
        name: '',
        file: operation.file,
        set: top,
        variables,
        start: operation.start,
        end: operation.end,
        argsStart: operation.argsStart,
        derived: undefined,
        definition: undefined,
        feed: { path: hops.map((hop) => hop.field.key), keys: feed.feed?.keys ?? [], type, via: 'path', parent: operation.name },
        route: { feed, parent: operation.name, path: printedPath },
      };
      const key = `${feed.name} ${printOperation({ ...pages, name: 'X' })}`;
      const shared = byDocument.get(key);
      if (shared) {
        routes.push({ feed, path: hops.map((hop) => hop.field.key), pages: shared, bind: routes.find((route) => route.pages === shared)!.bind });
        continue;
      }
      byDocument.set(key, pages);
      stepsOf.set(pages, steps);
      routes.push({ feed, path: hops.map((hop) => hop.field.key), pages, bind });
    }
    // Named after this operation and the feed (\`module_Parent_Feed_feedPagesQuery\`); a feed with two routes here numbers them in order.
    const module = `${operation.name.split('_')[0]}_`;
    const counts = new Map<OperationIR, OperationIR[]>();
    for (const route of routes) {
      const list = counts.get(route.feed) ?? [];
      if (!list.includes(route.pages)) list.push(route.pages);
      counts.set(route.feed, list);
    }
    for (const [feed, list] of counts) {
      const own = feed.name.startsWith(module) ? feed.name.slice(module.length) : feed.name;
      list.forEach((pages, index) => {
        pages.name = `${base}_${list.length > 1 ? `${index + 1}_` : ''}${own}`;
        for (const step of stepsOf.get(pages) ?? []) step.note = `how ${pages.name} finds its entity`;
      });
    }
    return routes;
  }
}
