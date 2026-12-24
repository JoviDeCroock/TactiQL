/**
 * The value a fragment's argument has at a spread, and the conflict when two spreads differ.
 */
import { START_QUERY } from '../../schema/codegen.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { walkSelectionSets, type Argument, type ArgValue, type FieldNode, type FragmentArgument, type FragmentIR, type PassedValue, type RootIR, type SpreadNode } from '../../ir.ts';
import { literalToValue, placeholderFor } from '../../shared/literal.ts';
import { printValue } from '../../shared/print.ts';
import { ambientDefaulted, collectVariables, evaluate, keyRecipeHelp, MAX_PASSED_THROUGH, printed, propOf, readsWith, sameArgument, substituteArguments, variable, type Env, type Keys } from '../link-functions.ts';
import type { KeyRefusal } from '../link.ts';
import { AmbientBindings } from './ambient-values.ts';

export abstract class BoundValues extends AmbientBindings {
  /**
   * TACTIQL1012 where the props a child reads a field argument of are handed on whole (`<Face {...props} />`): the prop
   * that carries the value (`look` of `look.size`), which is what to pass by name.
   */
  private wholeMessage(arg: FragmentArgument, child: FragmentIR, prop: string): string {
    const component = this.host.functionOf?.(child) ?? 'Child';
    const attribute = arg.slot.path[0] ?? prop;
    const read = arg.slot.path.length > 1 ? `"${arg.slot.path.join('.')}", from its prop "${attribute}"` : `its prop "${attribute}"`;
    return `<${component}> reads a field with ${read}, so that value must be known when the query starts, but "${attribute}" is not passed ` +
      'by name here: only the spread attribute could hold it, and the compiler does not see into a props object handed on as a whole. ' +
      `Destructure the props this component uses and pass each prop <${component}> takes by name, "${attribute}" among them: ${attribute}={${attribute}}.`;
  }

  /** Values change which data comes back, so one that is not known is an error. */
  protected valueBinding(
    arg: FragmentArgument,
    passed: PassedValue | undefined,
    rootArgs: readonly FragmentArgument[],
    spread: SpreadNode,
    child: FragmentIR,
    root: RootIR,
  ): ArgValue | undefined {
    const prop = propOf(arg);
    const site = { file: root.file, start: spread.start, end: spread.end };
    if (!passed) {
      if (arg.type.endsWith('!') && !arg.default) {
        this.problem(codes.missingArgument,
          `${child.name} needs "${prop}" (${arg.type}) for a field argument, but it is not passed here. Pass "${prop}", or give it a literal default where it is destructured.`,
          site, { related: [{ file: child.file, start: child.start, end: child.end, message: `${child.name} is defined here` }], recipe: 'pass-prop' });
      }
      return undefined;
    }
    switch (passed.kind) {
      case 'literal': {
        const value = literalToValue(passed.value, this.linker.inputType(arg.type));
        if (!value) {
          this.problem(codes.unknownArgument, `The value passed as "${prop}" here is not a valid ${arg.type}. Pass a ${arg.type}.`, site, { recipe: 'valid-value' });
        }
        return value;
      }
      case 'hoist': {
        let expr = passed.expr;
        // Where the call is not reached the value does not matter, but a field that
        // needs one still needs a valid one: the hoisted guards pick a placeholder.
        if (arg.type.endsWith('!') && !arg.default && (passed.when || passed.unsure)) {
          const value = placeholderFor(this.linker.inputType(arg.type));
          const placeholder = value === undefined ? undefined : JSON.stringify(value);
          if (passed.unsure || placeholder === undefined) {
            this.problem(codes.unknownArgument,
              `"${prop}" of ${child.name} is a required field argument, but the call passing it only runs behind a condition the query ` +
              `cannot evaluate when it starts, so it may have no value then. Give "${prop}" a literal default, or pass a value that is always defined.`,
              site, { recipe: 'always-defined' });
            return undefined;
          }
          expr = `${passed.when} ? ${/^[\w$.?]+$/.test(expr) ? expr : `(${expr})`} : ${placeholder}`;
        }
        return variable(this.addVariable(passed.hint ?? arg.name, arg.type, expr, arg.default && printValue(arg.default)));
      }
      case 'slot': {
        const own = rootArgs.find((other) => sameArgument(other, 'value', arg.type, passed));
        if (own) return variable(own.name);
        if (root.kind === 'fragment' && this.linker.overflowing.has(root)) {
          this.problem(codes.tooManyPassedThrough,
            `"${passed.label}" is passed on as "${prop}" of ${child.name}, but ${root.name} passes more than ${MAX_PASSED_THROUGH} props on to the ` +
            'components it renders, which the query does not follow. Pass fewer parts of its props on, or render the component that reads it from the component that starts the query, and pass the value from there.',
            site, { recipe: 'pass-from-start' });
          return undefined;
        }
        const leaf = passed.defaults.at(-1)!;
        const reason = leaf.kind === 'dynamic'
          ? `its default value (${leaf.text}) is not a literal. Use a literal default, or compute the value in the component that starts the query`
          : 'it is not known when the query starts';
        this.problem(codes.unknownArgument, `"${passed.label}" is passed on as "${prop}" of ${child.name}, but ${reason}.`, site,
          { recipe: leaf.kind === 'dynamic' ? 'literal-default' : 'pass-literal-or-prop' });
        return undefined;
      }
      case 'ambient':
        return this.passedAmbient({ ...ambientDefaulted(passed.value, arg.defaults.at(-1)!), name: '', type: arg.type, hint: passed.value.hint || prop }, root);
      case 'unknown': {
        const at = { file: root.file, start: passed.start, end: passed.end };
        const what = `"${prop}" of ${child.name} is a field argument, so its value must be known when the query starts`;
        // (An index of a list's items, or the query's own data: nothing declared before the query starts can be either.)
        const component = this.host.functionOf?.(child) ?? 'Child';
        const from = passed.reason === 'late' ? passed.from : undefined;
        const lateFrom = from && `${what}, but "${passed.text}" is computed from ` +
          (from.kind === 'index'
            ? `"${from.text}", the index ${from.method}() gives each item, and a query reads a field with one value, not one for each item. `
            : `data of the query ("${from.text}"), which is there only once the query has run. `) +
          `Read the field with ${from.kind === 'index' ? 'one value for every item' : 'a value known when the query starts'} (a literal, or a prop or state of the component that starts the query), ` +
          `or have <${component}> start a query of its own that reads the field, and pass it the value as a prop: ${prop}={${passed.text}}.`;
        const messages = {
          late: lateFrom || `${what}, but "${passed.text}" is not: use values declared before ${START_QUERY}() runs and the language's conversions of them (Number(x), text.trim()), without other calls or query data.`,
          throws: `${what}, but "${passed.text}" may throw where the query starts, and the guards around this call cannot keep it from running there. Compute the value with property reads only, guard the call with values known when the query starts (if, ?:, &&, ||, ??), or compute the value in the component that starts the query.`,
          written: `${what}, but "${passed.text}" is assigned to after it is declared, so the value the query starts with may not be the one passed here. Pass a value that is never reassigned or changed.`,
          local: `${what}, but ` + (passed.part ? `"${passed.part}" in "${passed.text}" is not` : `"${passed.text}" is not`) + '. Read the value in the child ' +
            'itself if every query can compute it there (a module-level const or signal, a context), pass a literal or one of this ' +
            `component's own props, or compute the value in the component that starts the query.`,
          definition: `${what}, but "${passed.text}" is not: this data comes from the definition "${passed.definition}", whose query starts with its argument ` +
            `and nothing else, not with this component's props or state. Make "${prop}" part of the argument ((query, { ..., ${prop} }) => ...), read the ` +
            `field with it in the definition, and pass it where the definition runs: startQuery(${passed.definition}, { ..., ${prop}: ${passed.text} }).`,
          spread: `${what}, but a spread attribute after it may override it. Pass "${prop}" after the spread.`,
          cloned: `${what}, but ${passed.text} may give this element another "${prop}" once it is made. Pass "${prop}" where the element is ` +
            'written and leave it out of the clone, or have the child read it from a context.',
          whole: this.wholeMessage(arg, child, prop),
          computed: `${what}, but the computed key in "${passed.text}" after it may override it. Use a plain property name, or pass "${prop}" after it.`,
          opaque: `${what}, but the compiler cannot see what is passed as "${prop}" here. Call it directly with "${prop}" as a literal or a prop.`,
          default: `${what}, but nothing is passed for it here and the default that applies (${passed.text}) is not a literal. Pass "${prop}", or use a literal default.`,
        };
        // A reader of a live query: no component starts it, and only literals and module-level values are computed where it runs.
        const live = passed.reason === 'local' && passed.live &&
          `${what}, but "${passed.text}" is not known where ${passed.live} runs, outside any render: it computes the arguments its readers ` +
          `pass from literals and module-level signals and values only. Pass one of those: keep the value in a module-level signal, which ` +
          `${passed.live} then follows.`;
        // The data comes from a function of the module that starts the query (`const three = () => startQuery().todos(...)`):
        // what the component that calls it has is not known there.
        const helper = passed.reason === 'local' && !passed.live && passed.startsIn &&
          `${what}, but "${passed.part ?? passed.text}" is not: this data comes from a query that starts in "${passed.startsIn}", a function ` +
          `called here, and "${passed.part ?? passed.text}" is not known in "${passed.startsIn}". Start the query in this component ` +
          `(startQuery() in place of the call of "${passed.startsIn}"), where "${passed.part ?? passed.text}" is known, or pass a literal.`;
        const recipes = {
          cloned: 'pass-where-written', late: 'declare-before', throws: 'guard-or-property-reads', written: 'never-reassigned', local: 'pass-literal-or-prop',
          definition: 'definition-argument', spread: 'pass-after-spread', whole: 'pass-by-name', computed: 'plain-key', opaque: 'call-directly', default: 'literal-default',
        } as const;
        this.problem(codes.unknownArgument, live || helper || messages[passed.reason], at,
          { recipe: live ? 'read-in-reader' : helper ? 'start-in-component' : from ? 'second-query' : recipes[passed.reason], ...(passed.reason === 'spread' && passed.fix ? { fix: { description: passed.fix.description, edits: [...passed.fix.edits] } } : {}) });
        return undefined;
      }
    }
  }

  /**
   * The keys of its own a spread is linked with: those of the site around it when it passes
   * that site's values on, else its own when its root's plan gives it some (see `KeyPlan`).
   */
  protected keysOf(spread: SpreadNode, child: FragmentIR, root: RootIR, outer: Keys | undefined): Keys | undefined {
    if (outer && this.linker.forwards(spread, child, root)) return outer;
    const known = this.siteKeys.get(spread);
    if (known) return known;
    const plan = this.linker.plan(root.file);
    const renames = plan.keyed.get(spread);
    if (!renames) return undefined;
    const other = plan.against.get(spread);
    const keys: Keys = {
      renames,
      site: this.host.position(root.file, spread.start),
      id: JSON.stringify([...renames].sort(([a], [b]) => (a < b ? -1 : 1))),
      note: `own key of the site at ${this.host.position(root.file, spread.start)}` +
        (other ? `: ${other.field} is read on this object at ${this.host.position(root.file, other.start)}` : ''),
    };
    this.siteKeys.set(spread, keys);
    return keys;
  }

  /** Spreads of one fragment in one selection set must agree on its value arguments. */
  protected checkConflict(
    seen: Map<string, { values: string; spread: SpreadNode; env: Env; root: RootIR }>,
    spread: SpreadNode,
    child: FragmentIR,
    env: Env,
    root: RootIR,
  ): void {
    const valueArgs = this.linker.argumentsOf(child).filter((arg) => arg.use === 'value');
    const values = valueArgs.map((arg) => `${propOf(arg)}: ${printed(env.get(arg.name)) || '(not passed)'}`).join(', ');
    const first = seen.get(child.name);
    if (!first) {
      seen.set(child.name, { values, spread, env, root });
      return;
    }
    if (first.values === values) return;
    // A value that is not known is reported as such (TACTIQL1012): not a conflict too.
    if (this.unknownBound.get(first.spread)?.size || this.unknownBound.get(spread)?.size) return;
    // The help names only the props that differ, as the source passes them.
    const differing = valueArgs.filter((arg) => printed(first.env.get(arg.name)) !== printed(env.get(arg.name)));
    const props = [...new Set(differing.map(propOf))].map((prop) => `"${prop}"`).join(', ');
    const [here, there] = [this.host.position(first.root.file, first.spread.start), this.host.position(root.file, spread.start)];
    const width = Math.max(here.length, there.length);
    const passedAt = (position: string, bound: Env) =>
      `  ${position.padEnd(width)}  ` + differing.map((arg) => `${propOf(arg)}: ${this.sourceOf(bound.get(arg.name))}`).join(', ');
    // The field it reads with them: in the child itself, or in a component the child renders.
    let read: FieldNode | undefined;
    walkSelectionSets(child.set, (set) => {
      for (const field of set.fields.values()) if (!read && this.linker.dependsOnArguments(field, child)) read = field;
    });
    const recipe = read
      ? this.liftRecipe(read.name, [
        { position: here, data: this.dataText(first.root, first.spread), args: substituteArguments(read.args, first.env) },
        { position: there, data: this.dataText(root, spread), args: substituteArguments(read.args, env) },
      ])
      : [];
    const name = this.linker.nameOf(child);
    const refusal = this.refusalOf(root, spread, first.root);
    const help = [
      ...recipe,
      `${recipe.length ? 'Or pass' : 'Pass'} ${name} the same ${props} in both places:`,
      passedAt(here, first.env),
      passedAt(there, env),
      read ? 'Or render one of them from a component that starts its own query.' : 'Or give one of them its own query: render it from a component that starts one.',
      ...(refusal ? [keyRecipeHelp(refusal.cause)] : []),
    ].join('\n');
    // What the child reads with them, as its source reads them (`comments({ first: comments })`).
    const reads = readsWith(child.set, differing);
    const component = child.name.split('_').at(-2) ?? child.name;
    this.problem(codes.argumentConflict,
      `${name} is given the same object at ${this.host.position(first.root.file, first.spread.start)} with ${first.values}, ` +
      `and here with ${values}` + (reads.length ? `, and ${component} reads ${reads.join(' and ')} with them` : '') +
      '. Both would read the same fields with different arguments' + this.refusalText(refusal) + '. ' +
      (read ? 'Read the field where both are rendered and pass the value, pass the same values, ' : 'Pass the same values, ') +
      'or move one of them to its own query.',
      { file: root.file, start: spread.start, end: spread.end },
      {
        related: [{ file: first.root.file, start: first.spread.start, end: first.spread.end, message: `first site of ${name}, with ${first.values}` }],
        help,
        recipe: read ? 'read-in-parent' : 'same-values',
      });
  }

  /** Whether a field's arguments use one of the env's arguments that was not known (see `unknownEnvs`). */
  protected readsUnknown(field: FieldNode, env: Env | undefined): boolean {
    const missing = env && this.unknownEnvs.get(env);
    if (!missing) return false;
    const used = new Set<string>();
    for (const arg of field.args) collectVariables(arg.value, used);
    return [...used].some((name) => missing.has(name));
  }

  /** Why a site that collides did not get response keys of its own (see `KeyPlan`). */
  protected refusalOf(root: RootIR, spread: SpreadNode | undefined, other?: RootIR): KeyRefusal | undefined {
    return (spread && this.linker.plan(root.file).refused.get(spread)) ?? this.apart(root, other);
  }

  /** That reason, as messages say it. */
  protected refusalText(refusal: KeyRefusal | undefined): string {
    return refusal ? `, and this site cannot read under keys of its own: ${refusal.why}` : '';
  }

  /**
   * Two readers of one query's data (a definition's, a hook's), each a part of a component of
   * its own: keys of its own are planned between the sites of one root.
   */
  private apart(root: RootIR, other: RootIR | undefined): KeyRefusal | undefined {
    if (!other || other === root || root.kind !== 'fragment' || other.kind !== 'fragment' || !root.consumer) return undefined;
    const name = (fragment: FragmentIR) => this.linker.nameOf(fragment);
    return {
      cause: 'readers',
      why: `${name(root)} and ${name(other)} each read ${root.consumer}'s data, which one query fetches for both, ` +
        'and the compiler gives keys of their own only to the sites of one component',
    };
  }

  /** The expression a site passes the data as (`viewer`), for help that shows code. */
  protected dataText(root: RootIR, spread: SpreadNode): string {
    const text = this.host.textOf?.(root.file, spread.start, spread.end) ?? '';
    return /^[\w$.?!]+$/.test(text) ? text : `(${text || 'data'})`;
  }

  /**
   * The fix that keeps both values when the read is in the component spread: read the field
   * where the sites are, once per site, and pass the value (`viewer.avatar({ size: 96 })`).
   */
  protected liftRecipe(field: string, sites: readonly { position: string; data: string; args: readonly Argument[] }[]): string[] {
    const width = Math.max(...sites.map((site) => site.position.length));
    const call = (site: (typeof sites)[number]) =>
      `${site.data}.${field}(${site.args.length ? `{ ${site.args.map((arg) => `${arg.name}: ${this.sourceOf(arg.value)}`).join(', ')} }` : ''})`;
    return [
      `Read ${field} where both are rendered, once for each, and pass the value as a prop instead of the object (the child can still take the object for its other fields):`,
      ...sites.map((site) => `  ${site.position.padEnd(width)}  ${call(site)}`),
    ];
  }
}
