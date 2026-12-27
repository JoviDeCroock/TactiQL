/**
 * Values bound outside a call: module constants, contexts' providers, guards and computed arguments.
 */
import { basename } from 'node:path';
import { codes } from '../../diagnostics/diagnostics.ts';
import { atomicText, computedKey, computedText, constant, joinParts, mixedArgumentAdvice, walkSelectionSets, type ArgValue, type ComputedArgument, type FragmentArgument, type FragmentIR, type JsLiteral, type PassedValue, type ProviderSite, type RootIR, type SelectionSet, type SpreadNode, type AmbientValue, type AmbientLive, type AmbientPlace, type AmbientWrite, ambientBindingKey, ambientKey } from '../../ir.ts';
import { graphqlName } from '../../project/module-names.ts';
import { literalToValue, placeholderFor, truthy } from '../../shared/literal.ts';
import { ambientDefaulted, ambientRead, asComputed, bySite, composed, evaluate, leafArgument, leafText, lookup, MAX_PASSED_THROUGH, sameArgument, TRUE, variable, writeReaches } from '../link-functions.ts';
import { LinkProblems } from './link-problems.ts';

export abstract class AmbientBindings extends LinkProblems {
  /** Values change which data comes back, so one that is not known is an error (in `BoundValues`). */
  protected abstract valueBinding(arg: FragmentArgument, passed: PassedValue | undefined, rootArgs: readonly FragmentArgument[], spread: SpreadNode, child: FragmentIR, root: RootIR): ArgValue | undefined;

  /**
   * The operation's variables for a fragment's ambient values, by the names its reads use:
   * the operation computes each where its query starts (see `AmbientValue`).
   */
  protected ambientEnv(fragment: FragmentIR): Map<string, ArgValue | undefined> {
    let env = this.ambientEnvs.get(fragment);
    if (env) return env;
    env = new Map();
    this.ambientEnvs.set(fragment, env);
    // In the native document the fragment's own arguments would hide variables of the same name.
    const own = new Set(this.linker.argumentsOf(fragment).map((arg) => arg.name));
    const operation = this.operation;
    // One error per fragment: the fix (a prop instead of the context) is the same for its reads.
    const outside = operation.outsideRender ? fragment.ambient?.find((value) => value.contexts.length) : undefined;
    if (outside) {
      this.problem(codes.ambientContextOutsideRender,
        `"${outside.text}" reads ${outside.contexts.join(', ')}, which ${operation.name} would compute where its query starts, but ${operation.outsideRender}: ` +
        'no context can be read there. Take the value as a prop instead, passed from a component that reads the context' +
        (operation.definition ? `, and make it part of the definition's argument: (query, { value }) => ..., startQuery(${operation.definition}, { value }).` : '.'),
        { file: outside.file, start: outside.start, end: outside.end },
        { related: [{ file: operation.file, start: operation.start, end: operation.end, message: `${operation.name} starts here` }] });
    }
    for (const value of fragment.ambient ?? []) {
      if (value.guard && this.isLate(fragment)) {
        env.set(value.name, TRUE);
        continue;
      }
      const self = this.ownLive(value);
      if (self) env.set(value.name, value.guard ? TRUE : this.ownLiveArgument(value, self));
      else env.set(value.name, value.contexts.length && outside ? undefined : this.ambientVariable(value, own));
    }
    return env;
  }

  /**
   * Whether data that may be of an earlier render reaches a fragment in this operation (`SpreadNode.late`, on the way to it):
   * what a query computes for itself now (a context, a signal) says nothing of what that render's query asked for.
   */
  private isLate(fragment: FragmentIR): boolean {
    if (!this.lateFragments) {
      const late = new Set<FragmentIR>(), seen = new Set<FragmentIR>();
      const walk = (set: SelectionSet, inLate: boolean): void => walkSelectionSets(set, (inner) => {
        for (const spread of inner.spreads.values()) {
          const child = this.host.fragmentOf(spread);
          const into = inLate || spread.late === true;
          if (!child || late.has(child) || (!into && seen.has(child))) continue;
          (into ? late : seen).add(child);
          walk(child.set, into);
        }
      });
      walk(this.operation.set, false);
      this.lateFragments = late;
    }
    return this.lateFragments.has(fragment);
  }

  /**
   * The live query running this operation, when an ambient value reads one of its signals
   * (`current.loading.value`, `current.data.value?.done`). The operation cannot compute it:
   * the live query computes its variables before it has a result (and a query cannot depend
   * on its own), so a condition on it selects the field unconditionally, and an argument is
   * an error (`ownLiveArgument`).
   */
  private ownLive(value: AmbientValue): AmbientLive | undefined {
    const operation = this.operation;
    if (operation.definition === undefined) return undefined;
    return value.lives?.find((live) => live.file === operation.file && live.at >= operation.start && live.at < operation.end);
  }

  /** TACTIQL1149: a field argument computed from the live query whose operation selects the field. */
  private ownLiveArgument(value: AmbientValue, live: AmbientLive): undefined {
    // The value as the module computes it (`cur.data.value?.tags.length`), not as the reader writes it: a local of a
    // component (`t?.tags.length`, with `const t = cur.data.value`) is not there at module level.
    const computed = value.template.map((part) => (typeof part === 'number' ? value.bindings[part]!.local : part)).join('');
    this.problem(codes.liveOwnResult,
      `"${value.text}" is read from ${live.name}, and ${this.operation.name}, which ${live.name} runs, would need it to start: a query ` +
      `cannot depend on its own result. Make a second definition that takes the value as its argument, and run it on ${live.name}'s ` +
      `data: export const second = api.live(secondQuery, computed(() => ${computed})).`,
      { file: value.file, start: value.start, end: value.end });
    return undefined;
  }

  private ambientVariable(value: AmbientValue, hidden: ReadonlySet<string>): ArgValue | undefined {
    const operation = this.operation;
    const at = { file: value.file, start: value.start, end: value.end };
    for (const binding of value.bindings) {
      if (binding.file === undefined || binding.file === operation.file || binding.export !== undefined) continue;
      this.problem(codes.ambientNotExported,
        `"${value.text}" is computed again where ${operation.name} starts (${this.host.position(operation.file, operation.start)}), which imports ` +
        `"${binding.local}" from ${basename(binding.file)} for it, but that module does not export it. ` +
        (binding.declares === 'class' ? `Export the class: export class ${binding.local} { ... }` : `Export it: export const ${binding.local} = ...`),
        at, {
          related: [{ file: operation.file, start: operation.start, end: operation.end, message: `${operation.name} starts here` }],
          ...(binding.exportAt !== undefined ? { fix: { description: `Export "${binding.local}" from ${basename(binding.file)}`, edits: [{ file: binding.file, start: binding.exportAt, end: binding.exportAt, text: 'export ' }] } } : {}),
        });
      return undefined;
    }
    const key = ambientKey(value);
    const existing = this.variables.find((v) => v.ambient && ambientKey({ ...v.ambient, type: v.type }) === key && !hidden.has(v.name));
    if (existing) return variable(existing.name);
    const base = graphqlName(value.hint);
    let name = base;
    for (let suffix = 2; this.variables.some((v) => v.name === name) || hidden.has(name); suffix++) name = `${base}_${suffix}`;
    const { template, bindings, contexts, contextKeys, file, start, end } = value;
    this.variables.push({ name, type: value.type, expr: value.expr, ambient: { template, bindings, contexts, contextKeys, file, start, end } });
    return variable(name);
  }

  /**
   * TACTIQL1137: a fragment reads a context in an ambient value (computed where the query
   * starts), and a component on the way there renders the spread inside a provider of
   * that context, which gives the reader another value. Only providers in sight count.
   */
  protected checkProviders(set: SelectionSet, root: RootIR, providers: readonly (ProviderSite & { file: string })[], stack: readonly string[]): void {
    const spreads: SpreadNode[] = [];
    walkSelectionSets(set, (inner) => spreads.push(...bySite(inner)));
    for (const spread of spreads) {
      if (stack.includes(spread.name)) continue;
      const child = this.host.fragmentOf(spread);
      if (!child) continue;
      const around = [...providers, ...(spread.providers ?? []).map((provider) => ({ ...provider, file: provider.file ?? root.file }))];
      const reported = new Set<number>();
      for (const value of around.length ? ambientRead(child) : []) {
        const provider = around.find((each) => value.contextKeys.includes(each.context));
        if (!provider || reported.has(provider.start)) continue;
        reported.add(provider.start);
        this.problem(codes.ambientProvider,
          `"${value.text}" reads ${provider.name}, which ${this.operation.name} reads where its query starts (${this.host.position(this.operation.file, this.operation.start)}), ` +
          `but a provider of ${provider.name} at ${this.host.position(provider.file, provider.start)}` +
          (provider.spread ? ' (its props are spread, so whatever they hold, it provides a value)' : '') +
          ' is between them and gives this component another value. ' +
          // A reader of a hook's or a context's data takes no prop for its field arguments (TACTIQL1005).
          `Provide ${provider.name} above the component that starts the query, or ` +
          (child.consumer ? `render this component outside the provider at ${this.host.position(provider.file, provider.start)}.` : 'pass the value as a prop.'),
          { file: value.file, start: value.start, end: value.end },
          { related: [{ file: provider.file, start: provider.start, end: provider.end, message: `the provider of ${provider.name}` }], recipe: 'provide-above' });
      }
      this.checkProviders(child.set, child, around, [...stack, spread.name]);
    }
  }

  /**
   * TACTIQL1004: a fragment reads a module-level value in an ambient value (computed where
   * the query starts), and a function on the way there writes it while it renders, after
   * the start (`const query = startQuery(); CFG.size = 64; <Avatar user={query.viewer} />`):
   * the query would send the value from before the write.
   */
  protected checkWrites(set: SelectionSet, root: RootIR, writes: readonly (AmbientWrite & { file: string })[], stack: readonly string[]): void {
    const spreads: SpreadNode[] = [];
    walkSelectionSets(set, (inner) => spreads.push(...bySite(inner)));
    for (const spread of spreads) {
      if (stack.includes(spread.name)) continue;
      const child = this.host.fragmentOf(spread);
      if (!child) continue;
      const around = [...writes, ...(spread.writes ?? []).map((write) => ({ ...write, file: write.file ?? root.file }))];
      for (const value of around.length ? ambientRead(child) : []) {
        const write = around.find((each) => value.places?.some((place) => writeReaches(each, place)));
        if (!write) continue;
        this.problem(codes.notHoistable,
          `"${value.text}" is computed where ${this.operation.name} starts its query (${this.host.position(this.operation.file, this.operation.start)}), ` +
          `but \`${write.text}\` changes it after that, before the component reading it renders, so the value sent would be stale where it is read. ` +
          'Compute the final value before the query starts, pass it in as a prop, or change a copy ({ ...x }) instead.',
          { file: write.file, start: write.start, end: write.end },
          { related: [{ file: value.file, start: value.start, end: value.end, message: `the read of "${value.text}" it makes stale` }], recipe: 'compute-final-value' });
      }
      this.checkWrites(child.set, child, around, [...stack, spread.name]);
    }
  }

  protected addVariable(hint: string, type: string, expr: string, fallback?: string): string {
    const existing = this.variables.find((v) => !v.ambient && v.expr === expr && v.type === type && v.default === fallback);
    if (existing) return existing.name;
    const base = graphqlName(hint);
    let name = base;
    for (let suffix = 2; this.variables.some((v) => v.name === name); suffix++) name = `${base}_${suffix}`;
    this.variables.push(fallback === undefined ? { name, type, expr } : { name, type, expr, default: fallback });
    return name;
  }

  /**
   * The values a spread binds the child's arguments to, in terms of the spreading
   * root: constants, operation variables (in an operation) or the root's own
   * arguments (in a fragment). `undefined` leaves an argument to its default.
   */
  protected bindingsOf(spread: SpreadNode, child: FragmentIR, root: RootIR): Map<string, ArgValue | undefined> {
    let out = this.bindings.get(spread);
    if (out) return out;
    out = new Map();
    this.bindings.set(spread, out);
    const rootArgs = root.kind === 'fragment' ? this.linker.argumentsOf(root) : [];
    for (const arg of this.linker.argumentsOf(child)) {
      if (arg.computed) {
        out.set(arg.name, this.computedBinding(arg, rootArgs, spread, child, root));
        continue;
      }
      const written = lookup(spread, arg);
      const passed = this.setByPackage(spread, arg, written) ?? written;
      if (arg.use === 'value' && passed?.kind === 'computed') {
        out.set(arg.name, this.computedBinding(asComputed(arg), rootArgs, spread, child, root));
        continue;
      }
      out.set(arg.name, arg.use === 'value'
        ? this.valueBinding(arg, passed, rootArgs, spread, child, root)
        : this.guardBinding(arg, passed, rootArgs, root, spread));
      if (arg.use === 'value' && passed?.kind === 'unknown' && out.get(arg.name) === undefined) {
        this.unknownBound.set(spread, (this.unknownBound.get(spread) ?? new Set()).add(arg.name));
      }
    }
    return out;
  }

  /**
   * A prop a condition reads that the element does not have, or has as a constant, but that a package's `cloneElement()` may
   * set where the element reaches it (`<Tabs><Tab todo={todo} /></Tabs>`, and `selected` by Material UI): not known. A field
   * argument keeps what is written.
   */
  private setByPackage(spread: SpreadNode, arg: FragmentArgument, passed: PassedValue | undefined): PassedValue | undefined {
    const [name] = arg.slot.path;
    if (arg.use === 'value' || spread.passed.leaves === undefined || name === undefined || (passed && passed.kind !== 'literal')) return undefined;
    const set = this.linker.host.clonedByPackages?.(spread, !!passed);
    // What the code writes on an element wins over props a package hands on (`Slot`), not over one it names.
    if (!set || !(set.names.has(name) || (set.open && !passed))) return undefined;
    return { kind: 'unknown', reason: 'cloned', text: name, start: spread.start, end: spread.end };
  }

  /** Guards widen whenever the value is not known as the query starts: fetch regardless. */
  private guardBinding(arg: FragmentArgument, passed: PassedValue | undefined, rootArgs: readonly FragmentArgument[], root: RootIR, spread: SpreadNode): ArgValue | undefined {
    if (!passed) return undefined;
    if (passed.kind !== 'literal' && (spread.late || (passed.kind === 'ambient' && root.kind === 'fragment' && this.isLate(root)))) return TRUE;
    const negate = arg.use === 'not';
    switch (passed.kind) {
      case 'literal':
        return constant(String(negate ? !truthy(passed.value) : truthy(passed.value)));
      case 'hoist': {
        if (!passed.timely) return TRUE;
        const prefix = negate ? 'not_' : arg.name.startsWith('has_') ? 'has_' : '';
        const hint = passed.hint ? prefix + passed.hint : arg.name;
        // `undefined` takes the child's default before it is tested, as in JavaScript;
        // `null` does not.
        const leaf = arg.defaults.at(-1)!;
        const expr = leaf.kind === 'literal' && truthy(leaf.value)
          ? negate ? `(${passed.expr}) !== undefined && !(${passed.expr})` : `(${passed.expr}) === undefined || !!(${passed.expr})`
          : `${negate ? '!' : '!!'}(${passed.expr})`;
        return variable(this.addVariable(hint, 'Boolean!', expr));
      }
      case 'slot': {
        if (!passed.timely) return TRUE;
        const own = rootArgs.find((other) => sameArgument(other, arg.use, arg.type, passed));
        return own ? variable(own.name) : TRUE;
      }
      case 'ambient': {
        // An `@include` the operation computes where it starts, as when the child tests the value itself (after its default).
        const value = ambientDefaulted(passed.value, arg.defaults.at(-1)!);
        const template = [negate ? '!(' : '!!(', ...value.template, ')'];
        const expr = `${negate ? '!' : '!!'}(${value.text})`;
        return this.passedAmbient({ ...value, name: '', template, expr, hint: (negate ? 'not_' : '') + (value.hint || arg.name), type: 'Boolean!', guard: true }, root);
      }
      case 'computed':
      case 'unknown':
        return TRUE;
    }
  }

  /**
   * A value the child computes from its props (`size: n * 2`), computed from what this
   * spread passes for them: folded when they are literals, the root's own argument for
   * the same computation over its slots in a fragment, and in an operation a variable
   * computed where the query starts from the expressions passed (`count * 2`).
   */
  private computedBinding(arg: FragmentArgument, rootArgs: readonly FragmentArgument[], spread: SpreadNode, child: FragmentIR, root: RootIR): ArgValue | undefined {
    const computed = arg.computed!;
    const site = { file: root.file, start: spread.start, end: spread.end };
    const leaves = computed.leaves.map((leaf) => ({ leaf, plain: leafArgument(arg, leaf), passed: lookup(spread, leafArgument(arg, leaf)) }));
    // What cannot be passed is reported as for the prop alone.
    const unknown = leaves.filter(({ passed }) => passed?.kind === 'unknown' || (passed?.kind === 'slot' && passed.defaults.at(-1)!.kind === 'dynamic'));
    if (unknown.length) {
      for (const { plain, passed } of unknown) this.valueBinding(plain, passed, rootArgs, spread, child, root);
      return undefined;
    }
    // Values every query can compute, passed on by a component that receives data: computed where the query starts.
    const ambient = leaves.filter(({ passed }) => passed?.kind === 'ambient');
    if (ambient.length) {
      const own = leaves.find(({ passed }) => passed?.kind === 'slot' || passed?.kind === 'computed')?.passed;
      if (own) {
        const first = ambient[0]!.passed as Extract<PassedValue, { kind: 'ambient' }>;
        const label = own.kind === 'slot' ? own.label : own.kind === 'computed' ? computedText(own.computed) : '';
        this.problem(codes.unknownArgument,
          `"${computedText(computed)}" of ${child.name} is a field argument computed from "${label}", which ${root.name} gets as a prop, and from ` +
          `"${first.value.text}", a value every query computes for itself: ` + mixedArgumentAdvice(first.value.text, label),
          site, { recipe: 'ambient-or-prop' });
        return undefined;
      }
      return this.computedAmbient(arg, leaves, root);
    }
    if (leaves.some(({ passed }) => passed?.kind === 'slot' || passed?.kind === 'computed')) {
      const passedOn = composed(spread, arg)!;
      const own = passedOn.computed
        ? rootArgs.find((other) => other.computed && other.type === arg.type && computedKey(other.computed) === computedKey(passedOn.computed))
        : rootArgs.find((other) => sameArgument(other, 'value', arg.type, passedOn.passed));
      if (own) return variable(own.name);
      this.problem(codes.tooManyPassedThrough,
        `"${computedText(computed)}" of ${child.name} is computed from props ${root.name} passes on, but ${root.name} passes more than ${MAX_PASSED_THROUGH} ` +
        'props on to the components it renders, which the query does not follow. Pass fewer parts of its props on, or render the component that reads it from the component that starts the query, and pass the value from there.',
        site, { recipe: 'pass-from-start' });
      return undefined;
    }
    const texts: string[] = [];
    const whens: string[] = [];
    for (const { leaf, plain, passed } of leaves) {
      const text = leafText(passed, leaf);
      if (text !== undefined) {
        texts.push(text);
        continue;
      }
      if (passed?.kind !== 'hoist') return undefined;
      // A required argument with no value where the call does not run: reported as for the prop alone.
      if (passed.unsure && arg.type.endsWith('!')) return this.valueBinding(plain, passed, rootArgs, spread, child, root);
      if (passed.when && !whens.includes(passed.when)) whens.push(passed.when);
      // The leaf's default applies where the value passed is undefined, as when the prop is destructured.
      const fallback = leaf.defaults.at(-1)!;
      const value = atomicText(passed.expr);
      texts.push(fallback.kind === 'literal' ? `(${value} === undefined ? ${atomicText(JSON.stringify(fallback.value))} : ${value})` : value);
    }
    const text = computed.template.map((part) => (typeof part === 'number' ? texts[part]! : part)).join('');
    const type = this.linker.inputType(arg.type);
    if (leaves.every(({ passed }) => passed?.kind !== 'hoist')) {
      const value = evaluate(text);
      const printed = value === undefined ? undefined : literalToValue(value as JsLiteral, type);
      if (printed) return printed;
      if (value === undefined && !arg.type.endsWith('!')) return undefined;
      this.problem(codes.unknownArgument,
        `"${computedText(computed)}" of ${child.name} is ${value === undefined ? 'undefined' : JSON.stringify(value) ?? String(value)} with the values passed here, ` +
        `which is not a valid ${arg.type}. Pass values it computes a valid ${arg.type} from.`,
        site, { recipe: 'valid-value' });
      return undefined;
    }
    let expr = text;
    if (whens.length && arg.type.endsWith('!')) {
      const placeholder = placeholderFor(type);
      if (placeholder === undefined) {
        this.problem(codes.unknownArgument,
          `"${computedText(computed)}" of ${child.name} is a required field argument, but the call passing its props only runs behind a condition ` +
          'the query cannot evaluate when it starts, so it may have no value then. Pass values that are always defined.',
          site, { recipe: 'always-defined' });
        return undefined;
      }
      expr = `${whens.join(' && ')} ? ${expr} : ${JSON.stringify(placeholder)}`;
    }
    return variable(this.addVariable(arg.name, arg.type, expr));
  }

  /**
   * A value the child computes from its props, when what is passed for them is values
   * every query can compute (and literals): one such value, the computation over them,
   * with each prop's literal default where the value passed is `undefined`.
   */
  private computedAmbient(
    arg: FragmentArgument,
    leaves: readonly { leaf: ComputedArgument['leaves'][number]; passed: PassedValue | undefined }[],
    root: RootIR,
  ): ArgValue | undefined {
    const computed = arg.computed!;
    const bindings: AmbientValue['bindings'][number][] = [];
    const contexts: string[] = [];
    const contextKeys: string[] = [];
    const lives: AmbientLive[] = [];
    const places: AmbientPlace[] = [];
    const templates: (string | number)[][] = [];
    const texts: string[] = [];
    let first: Omit<AmbientValue, 'name' | 'type'> | undefined;
    for (const { leaf, passed } of leaves) {
      const literal = leafText(passed, leaf);
      if (literal !== undefined) {
        templates.push([literal]);
        texts.push(literal);
        continue;
      }
      if (passed?.kind !== 'ambient') return undefined;
      const value = passed.value;
      first ??= value;
      const own = value.template.map((part) => {
        if (typeof part !== 'number') return part;
        const binding = value.bindings[part]!;
        const index = bindings.findIndex((other) => ambientBindingKey(other) === ambientBindingKey(binding));
        return index < 0 ? bindings.push(binding) - 1 : index;
      });
      value.contextKeys.forEach((key, index) => {
        if (contextKeys.includes(key)) return;
        contextKeys.push(key);
        contexts.push(value.contexts[index]!);
      });
      for (const live of value.lives ?? []) if (!lives.some((other) => other.file === live.file && other.at === live.at)) lives.push(live);
      places.push(...(value.places ?? []));
      // The prop's default applies where the value passed is undefined, as when the prop is destructured.
      const fallback = leaf.defaults.at(-1)!;
      const text = atomicText(value.text);
      if (fallback.kind === 'literal') {
        const instead = atomicText(JSON.stringify(fallback.value));
        templates.push(['((', ...own, `) === undefined ? ${instead} : (`, ...own, '))']);
        texts.push(`(${text} === undefined ? ${instead} : ${text})`);
      } else {
        templates.push(['(', ...own, ')']);
        texts.push(text);
      }
    }
    if (!first) return undefined;
    const template = joinParts(computed.template.flatMap((part) => (typeof part === 'number' ? templates[part]! : [part])));
    const text = computed.template.map((part) => (typeof part === 'number' ? texts[part]! : part)).join('');
    return this.passedAmbient({
      name: '', type: arg.type, text, expr: text, hint: arg.name, template, bindings, contexts, contextKeys,
      file: first.file, start: first.start, end: first.end,
      ...(lives.length ? { lives } : {}),
      ...(places.length ? { places } : {}),
    }, root);
  }

  /**
   * The operation's variable for a value every query can compute that a function on the
   * way passes on as a child's argument (see `PassedValue`): as for a fragment's own
   * ambient values (see `ambientEnv`), never one of the spreading fragment's names.
   */
  protected passedAmbient(value: AmbientValue, root: RootIR): ArgValue | undefined {
    const self = this.ownLive(value);
    if (self) return value.guard ? TRUE : this.ownLiveArgument(value, self);
    const operation = this.operation;
    if (value.contexts.length && operation.outsideRender) {
      this.problem(codes.ambientContextOutsideRender,
        `"${value.text}" reads ${value.contexts.join(', ')}, which ${operation.name} would compute where its query starts, but ${operation.outsideRender}: ` +
        'no context can be read there. Read the context in the component that receives the value instead.',
        { file: value.file, start: value.start, end: value.end });
      return undefined;
    }
    const hidden = new Set(root.kind === 'fragment' ? [...this.linker.argumentsOf(root).map((arg) => arg.name), ...(root.ambient ?? []).map((each) => each.name)] : []);
    return this.ambientVariable(value, hidden);
  }
}
