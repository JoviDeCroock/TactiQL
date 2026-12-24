/** What a production build says of reads that end in no query. */
import { ownFrame, within } from '../checker/text-reads.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import type { Compiler } from './compiler.ts';

/**
 * The reads of the project that end in no query (TACTIQL1020), which only a check of the whole project tells. Nothing else
 * would say them to who builds without `tactiql check`, and in production the runtime reads undefined where in
 * development it throws. The project is checked once, when a module first holds reads for other modules' queries; the
 * modules compiled after it take the analyses it made.
 */
export class UnfetchedReads {
  private all: readonly Diagnostic[] | undefined;

  /** Those of a module. */
  of(compiler: Compiler, file: string): readonly Diagnostic[] {
    return within(ownFrame(), () => {
      if (!this.all) {
        // A fragment is what may be in no query: a module without one has nothing to lose.
        if (!compiler.analyze(file)?.fragments.size) return [];
        this.all = compiler.check().diagnostics.filter((diagnostic) => diagnostic.code === codes.orphanReads && diagnostic.severity === 'error');
      }
      return this.all.filter((diagnostic) => diagnostic.file === file);
    });
  }
}
