/**
 * NOGQL1342, a note: a guard the query cannot compute where it starts covers something that
 * costs (a component, a hook or function given the data, a list, a field with arguments), so
 * that is fetched whatever the guard says. Made where an operation is linked, from what `why`
 * says it drops (`droppedIn`): the same guards, the same reasons.
 */
import type { Compiler, LinkedOperation } from './compiler.ts';
import { codes, type Diagnostic } from './diagnostics.ts';
import type { OperationIR } from './ir.ts';
import { droppedIn, type WhyDroppedGuard } from './why.ts';

/** The notes of an operation: one per guard it drops around something that costs. */
export function guardNotes(compiler: Compiler, ir: OperationIR, operation: LinkedOperation): Diagnostic[] {
  // (A definition's guards are its readers': what it returns is read where they are.)
  if (operation.kind !== 'query' || ir.definition) return [];
  const out: Diagnostic[] = [];
  for (const { guard, fields } of droppedIn(compiler, ir, operation)) {
    // Where it is decided: the value a parent passes for a child's prop, else the guard.
    const at = guard.passed ?? guard;
    const analysis = compiler.analyze(at.file);
    if (!analysis) continue;
    const shown = fields.slice(0, 4).join(', ') + (fields.length > 4 ? `, and ${fields.length - 4} more` : '');
    const what = guard.around.spread !== undefined ? `what ${guard.around.text} reads (${shown})` : `"${guard.around.text}"`;
    const whom = guard.list ? ` for every item of ${guard.list}` : '';
    // A call that could move before the query starts: that fix, written out (of a root field it is NOGQL1101, said already).
    const fix = guard.why === 'a call' && !guard.passed && guard.file === ir.file ? analysis.movableGuardFix(ir, guard.start, guard.end) : undefined;
    if (fix && analysis.diagnostics.some((diagnostic) => diagnostic.code === codes.rootGuardNotDecided && diagnostic.start === guard.start)) continue;
    const { subject } = droppedGuard(guard);
    const { reason, recipe, instead } = fix ? { reason: 'a call, which the query does not make where it starts', recipe: 'compute-before' as const, instead: `${fix} ` } : cause(guard);
    const diagnostic = analysis.diagnostic('note', codes.guardDropped, at.start, at.end,
      `${subject} is ${reason}, so the query cannot keep it as a condition: ${what} is fetched${whom} whatever it says. ${instead}` +
      `${instead ? 'Or give' : 'Give'} the part its own query by id (a second request, only where it is shown), or keep it with // nogql-ignore ${codes.guardDropped} on the line before.`,
      { recipe });
    if (guard.passed) diagnostic.related = [compiler.locate(guard.file, guard.start, guard.end, `the guard "${guard.text}" it decides`)];
    out.push(diagnostic);
  }
  return out;
}

/**
 * A dropped guard in the note's words: what it is (`"open"`, or `"todo.done", passed for
 * "done",`) and why the query cannot keep it. The operations snapshot and `nogql diff` say it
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
