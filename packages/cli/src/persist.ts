/**
 * `tactiql persist`: writes the persisted operations manifest.
 */
import { resolve } from 'node:path';
import { manifestText, why, writeManifestFile } from '@tactiql/compiler';
import { UsageError } from './errors.ts';
import { Context } from './context.ts';
import type { CommandOptions } from './help.ts';
import { withCompiler } from './project.ts';
import { testOnlySummary } from './check.ts';

/** `tactiql persist [file]`: the persisted operations manifest, written once the project checks. */
export function persistCommand(context: Context, args: string[], options: CommandOptions): Promise<number> {
  return withCompiler(context, options.config, (compiler) => {
    const result = compiler.check();
    const ok = context.report(result.diagnostics);
    const config = compiler.config;
    const file = resolve(context.cwd, args[0] ?? config.persisted?.manifest ?? 'persisted-operations.json');
    if (ok) {
      try {
        writeManifestFile(file, manifestText(result.operations, config.root));
      } catch (error) {
        const why = (error as NodeJS.ErrnoException).code === 'EISDIR' ? 'it is a directory' : (error as Error).message;
        throw new UsageError(`Cannot write the manifest to ${context.display(file)}: ${why}. Give the file to write, like dist/persisted-operations.json.`);
      }
    }
    if (context.json) {
      context.emit({
        ok,
        diagnostics: context.diagnostics(result.diagnostics),
        manifest: ok ? context.display(file) : undefined,
        operations: result.operations.filter((operation) => !operation.test).map((operation) => ({ name: operation.name, kind: operation.kind, id: operation.id })),
      });
    } else if (ok) {
      console.log(`Wrote ${Object.keys(result.manifest).length} operation(s) to ${context.display(file)}${testOnlySummary(result.operations)}`);
    }
    return ok ? 0 : 1;
  });
}
