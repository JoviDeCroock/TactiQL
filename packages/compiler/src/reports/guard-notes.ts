/**
 * TACTIQL1342, a note: a guard the query cannot compute where it starts covers something that
 * costs (a component, a hook or function given the data, a list, a field with arguments), so
 * that is fetched whatever the guard says. Made where an operation is linked, from what `why`
 * says it drops (`droppedIn`): the same guards, the same reasons.
 */
import type { Compiler } from '../compiler/compiler.ts';
import type { LinkedOperation } from '../compiler/compiler-types.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { askedAgain } from '../link/again.ts';
import type { FragmentIR, OperationIR, SelectionSet } from '../ir.ts';
import { droppedIn, keyedSitesIn, type KeyedSite, type WhyDroppedGuard } from './why.ts';

/**
 * TACTIQL1349, a note: a component that reads its object again by its key (`startQuery(todo)`)
 * rendered for every item of a list with no guard, one request per item.
 */
export function keyedNotes(compiler: Compiler, ir: OperationIR, operation: LinkedOperation): Diagnostic[] {
  if (operation.kind !== 'query') return [];
  const out: Diagnostic[] = [];
  for (const site of keyedSitesIn(compiler, ir)) {
    if (!site.list || site.guarded) continue;
    const analysis = compiler.analyze(site.file);
    if (!analysis) continue;
    const { component, text, operation: keyed } = site.query;
    const element = analysis.sourceText.slice(site.start, site.end).split('\n')[0]!.trim();
    // A hook of the component may be the one that calls it (`useMore(todo)` in Author): the guard goes around the element.
    const reads = site.rendered === component ? `${component} reads ${text} again with startQuery(${text})` : `${site.rendered} reads ${text} again, with startQuery(${text}) in ${component}`;
    out.push(analysis.diagnostic('note', codes.keyedPerItem, site.start, site.end,
      `${element} renders ${site.rendered} for every item of ${site.list}, and ${reads}: ` +
      `a request per item (${keyed.name}), each sent as its row mounts. Behind a guard ({open && ${element}}) a row asks only when it ` +
      `shows it; ${site.rendered} reading ${text} itself asks it with the list, in one request. Or keep it with // tactiql-ignore ` +
      `${codes.keyedPerItem} on the line before.`, { recipe: 'on-demand' }));
  }
  return out;
}

/** How often a keyed operation is asked, from where it is handed its object: the operations snapshot's words. */
export function askedOnce(sites: readonly KeyedSite[]): string[] {
  // Per list (or none) and guard: the objects handed over, which are a request each (one object twice is one request).
  const groups = new Map<string, { site: KeyedSite; values: Set<string> }>();
  for (const site of sites) {
    const id = `${site.from}|${site.list ?? ''}|${site.rendered}|${site.guarded}`;
    const group = groups.get(id) ?? { site, values: new Set<string>() };
    group.values.add(site.value);
    groups.set(id, group);
  }
  const out = new Set<string>();
  for (const { site, values } of groups.values()) {
    const component = site.rendered;
    const where = site.guarded ? ', where a guard shows it' : '';
    const times = values.size === 1 ? 'once' : `${values.size} times (${[...values].sort().join(', ')})`;
    out.add(site.list ? `asked ${times} per item of ${site.list} that renders ${component}${where}` : `asked once per ${component} mounted${where}`);
  }
  return [...out].sort();
}

/** The notes of an operation: one per guard it drops around something that costs. */
export function guardNotes(compiler: Compiler, ir: OperationIR, operation: LinkedOperation): Diagnostic[] {
  // (A definition's guards are its readers': what it returns is read where they are.)
  if (operation.kind !== 'query' || ir.definition) return [];
  const out: Diagnostic[] = [];
  const keys = new Set(compiler.config.keyFields);
  for (const { guard, fields } of droppedIn(compiler, ir, operation)) {
    // A component given only its object's key fetches nothing the guard could save (one that reads it again, startQuery(todo), asks where it shows):
    // the config's key fields, or what the type is asked again by (`name` for refetch: { Board: 'board' }).
    if (guard.around.spread !== undefined && fields.every((field) => keys.has(field) || askedBy(compiler, ir, guard.around.spread!).includes(field))) continue;
    // Where it is decided: the value a parent passes for a child's prop, else the guard.
    const at = guard.passed ?? guard;
    const analysis = compiler.analyze(at.file);
    if (!analysis) continue;
    const shown = fields.slice(0, 4).join(', ') + (fields.length > 4 ? `, and ${fields.length - 4} more` : '');
    const what = guard.around.spread !== undefined ? `what ${guard.around.text} reads (${shown})` : `"${guard.around.text}"`;
    const whom = guard.list ? ` for every item of ${guard.list}` : '';
    // A call that could move before the query starts: that fix, written out (of a root field it is TACTIQL1101, said already).
    const fix = guard.why === 'a call' && !guard.passed && guard.file === ir.file ? analysis.movableGuardFix(ir, guard.start, guard.end) : undefined;
    if (fix && analysis.diagnostics.some((diagnostic) => diagnostic.code === codes.rootGuardNotDecided && diagnostic.start === guard.start)) continue;
    const { subject } = droppedGuard(guard);
    const { reason, recipe, instead } = fix ? { reason: 'a call, which the query does not make where it starts', recipe: 'compute-before' as const, instead: `${fix} ` } : cause(guard);
    const own = guard.around.spread !== undefined ? againWords(compiler, ir, guard.around.spread, guard.around.text) : undefined;
    const part = own ?? 'give the part its own query by id (a second request, only where it is shown)';
    const diagnostic = analysis.diagnostic('note', codes.guardDropped, at.start, at.end,
      `${subject} is ${reason}, so the query cannot keep it as a condition: ${what} is fetched${whom} whatever it says. ${instead}` +
      `${instead ? `Or ${part}` : part[0]!.toUpperCase() + part.slice(1)}, or keep it with // tactiql-ignore ${codes.guardDropped} on the line before.`,
      { recipe });
    if (guard.passed) diagnostic.related = [compiler.locate(guard.file, guard.start, guard.end, `the guard "${guard.text}" it decides`)];
    out.push(diagnostic);
  }
  return out;
}

/**
 * The second way of TACTIQL1342's note for a component (`<Details todo={todo} />`): read the
 * object again by its key in it, `startQuery(todo)`, a request of its own sent only where it
 * shows; or the config line that would make its type asked again; undefined when nothing can.
 */
function againWords(compiler: Compiler, ir: OperationIR, spread: string, element: string): string | undefined {
  const fragment = fragmentIn(compiler, ir.set, spread, new Set());
  if (!fragment || fragment.consumer) return undefined;
  const component = /^<([\w.$]+)/.exec(element)?.[1];
  if (!component) return undefined;
  const parameter = fragment.name.slice(fragment.name.lastIndexOf('_') + 1);
  // It reads it again already: what it reads of the object itself is the parent's, read it from what that returns.
  const already = compiler.analyze(fragment.file)?.keyedQueries().find((query) => query.fragments.includes(fragment.name));
  if (already) {
    return `have ${component} read those from what ${'startQuery'}(${already.text}) in it returns instead of from ${parameter}: ` +
      `that is a request of its own, sent only where it is shown`;
  }
  const way = askedAgain(compiler.schema, fragment.on, compiler.refetchFieldOf(fragment.on));
  if ('none' in way) return undefined;
  const call = `const more = startQuery(${parameter})`;
  return 'by' in way
    ? `have ${component} read ${parameter} again by its key, ${call} in it, and read from more: a request of its own, sent only where it is shown`
    : `have ${component} read ${parameter} again by its key (${call} in it, a request of its own sent only where it is shown) once the config says how: ${way.config}`;
}

/** The fields a spread's type is asked again by (`id` for `node(id:)`, `name` for refetch: { Board: 'board' }); none when it cannot be. */
function askedBy(compiler: Compiler, ir: OperationIR, spread: string): string[] {
  const fragment = fragmentIn(compiler, ir.set, spread, new Set());
  if (!fragment) return [];
  const way = askedAgain(compiler.schema, fragment.on, compiler.refetchFieldOf(fragment.on));
  return 'by' in way ? (compiler.schema.schema.getQueryType()?.getFields()[way.by]?.args.map((arg) => arg.name) ?? []) : [];
}

/** A fragment an operation spreads, by name, through the fragments it spreads. */
function fragmentIn(compiler: Compiler, set: SelectionSet, name: string, seen: Set<string>): FragmentIR | undefined {
  for (const spread of set.spreads.values()) {
    if (seen.has(spread.name)) continue;
    seen.add(spread.name);
    const fragment = compiler.analyze(spread.file)?.fragments.get(spread.name);
    if (!fragment) continue;
    if (spread.name.split(' ')[0] === name) return fragment;
    const found = fragmentIn(compiler, fragment.set, name, seen);
    if (found) return found;
  }
  for (const field of set.fields.values()) {
    const found = field.set && fragmentIn(compiler, field.set, name, seen);
    if (found) return found;
  }
  for (const inline of set.inline.values()) {
    const found = fragmentIn(compiler, inline, name, seen);
    if (found) return found;
  }
  return undefined;
}

/**
 * A dropped guard in the note's words: what it is (`"open"`, or `"todo.done", passed for
 * "done",`) and why the query cannot keep it. The operations snapshot and `tactiql diff` say it
 * with them; `places` leaves out a line number (`declared after the query starts`), as the
 * snapshot file has none.
 */
export function droppedGuard(guard: { text: string; why: string; passed?: { text: string } }, places = false): { subject: string; reason: string } {
  const subject = guard.passed ? `"${guard.passed.text}", passed for "${guard.text}",` : `"${guard.text}"`;
  const reason = cause(guard).reason;
  return { subject, reason: places ? reason.replace(/^declared at line \d+, after /, 'declared after ') : reason };
}

/** Why a guard cannot be a condition, in the note's words, the recipe for it, and what writing it before the query starts would do. */
function cause(guard: Pick<WhyDroppedGuard, 'why' | 'text'>): { reason: string; recipe: 'compute-before' | 'own-query' | 'write-if'; instead: string } {
  const late = /^declared at line (\d+), after (.+)$/.exec(guard.why);
  if (late) {
    return {
      reason: `declared at line ${late[1]}, after ${late[2]}`,
      recipe: 'compute-before',
      instead: `Declared before ${late[2]}, it would be @include: fetched only while it holds, and the whole query asked again each time it changes. `,
    };
  }
  if (guard.why === 'a call') {
    return { reason: 'a call, which the query does not make where it starts', recipe: 'compute-before', instead: 'Called into a const before startQuery(), it would be @include. ' };
  }
  if (guard.why === 'tested by a switch case') {
    return {
      reason: 'tested by a switch case', recipe: 'write-if',
      instead: `Tested with if or ?: instead (${guard.text} === ... ? ... : null), it would be @include: fetched only while it holds. `,
    };
  }
  if (guard.why === 'query data') return { reason: 'query data, and a query cannot depend on its own answer', recipe: 'own-query', instead: '' };
  if (guard.why === 'local state') return { reason: "the component's own state, which the query that includes it starts before", recipe: 'own-query', instead: '' };
  if (/^(in |the read is in )/.test(guard.why)) return { reason: `tested apart from rendering (${guard.why})`, recipe: 'compute-before', instead: '' };
  return { reason: guard.why, recipe: 'own-query', instead: '' };
}
