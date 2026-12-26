/**
 * Schema data that leaves a function through `throw` (`if (result.__typename === 'SaveFailed') throw result.problem`).
 * What catches it has it typed `any` or `unknown`, in a `catch`, a promise's rejection or an error boundary, so no field
 * read from it there can be followed back to the query: TACTIQL1160 at the value thrown.
 */
import type { Ast } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { prefetchTypes, typeAt } from '../checker-access.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { mayHoldSchema } from '../callbacks/passed-through.ts';
import { shortText } from '../provenance.ts';
import { reportAt, skipOuter } from '../syntax-helpers.ts';

/** Reports each value of `thrown` (the expressions of `throw` statements) that is schema data or an object holding some. */
export function checkThrown(mod: ModuleAnalysis, thrown: readonly Ast.Node[]): void {
  if (!thrown.length) return;
  prefetchTypes(mod, thrown);
  for (const expression of thrown) {
    const type = typeAt(mod, expression);
    // A promise thrown to suspend: React waits for it, and reads nothing of what it brings.
    if (mod.facts.propertySymbol(type, 'then')) continue;
    const carried = carriedAt(mod, expression).length > 0;
    if (!carried && !mayHoldSchema(mod, expression)) continue;
    // Said already where it was put in what is thrown (`throw new SaveError(result.problem)`, TACTIQL1007).
    const start = expression.getStart(mod.sourceFile);
    if (mod.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start >= start && diagnostic.end <= expression.end)) continue;
    const own = mod.checker.typeToString(type);
    const text = shortText(mod, skipOuter(mod, expression));
    reportAt(mod, 'error', codes.typedAny, expression,
      `"${text}" is ${carried ? '' : 'an object that holds '}schema data (${own}) thrown here. What catches it has it typed any or unknown, ` +
        'so the fields read from it there cannot be followed back to the query and are not fetched. Read what the catch needs before ' +
        `the throw: throw new Error(${carried ? `${text}.message` : '...'}), with the fields it shows.`,
      { recipe: 'throw-the-fields' });
  }
}
