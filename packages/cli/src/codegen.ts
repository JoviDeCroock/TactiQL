/**
 * `tactiql codegen`: writes the schema module and the generated files, and the operations snapshot.
 */
import { convertedScalarsNote, scalarsHint, SchemaModel, unconfiguredScalars, writeSchemaModule, generatedFiles, staleGeneratedFiles, graphcacheVersionDiagnostic, type Diagnostic, namesakesIn, renamedNote, snapshotFile, snapshotState, writeSnapshot } from '@tactiql/compiler';
import { UsageError } from './errors.ts';
import { Context } from './context.ts';
import type { CommandOptions } from './help.ts';
import { load, withCompiler } from './project.ts';

/**
 * Codegen's operations snapshot: compiled from the whole project, written when it differs
 * (never with --check). Not written while the project has errors or cannot be compiled.
 */
async function codegenSnapshot(context: Context, configFile: string | undefined, check: boolean, schema: SchemaModel): Promise<{ file: string; stale: boolean; written: boolean; skipped?: string; renamed?: string; unparsable?: Diagnostic[] }> {
  const file = context.display(context.config.snapshot!.file);
  try {
    return await withCompiler(context, configFile, (compiler) => {
      const result = compiler.check();
      if (result.diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
        // A module that does not parse is said here, where it is: codegen fails on it (TACTIQL2008).
        const unparsable = result.diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL2008');
        return { file, stale: false, written: false, skipped: 'the project has errors ("tactiql check" lists them); run codegen again once it compiles', ...(unparsable.length ? { unparsable } : {}) };
      }
      const state = snapshotState(compiler, result.operations, true)!;
      const stale = state.current !== state.text;
      // Operations renamed since the file was written: said where the file is, in CI too.
      const renamed = stale && state.current !== undefined ? renamedNote(state, namesakesIn(compiler)) : '';
      return { file, stale, written: !check && writeSnapshot(state), ...(renamed ? { renamed } : {}) };
    }, schema);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    return { file, stale: false, written: false, skipped: `the project does not compile: ${error.message}` };
  }
}

/** `tactiql codegen [--check] [--snapshot]`: the schema module and the generated files, and the operations snapshot. */
export async function codegenCommand(context: Context, options: CommandOptions): Promise<number> {
  const config = await load(context, options.config);
  let files: string[];
  let stale: string[];
  let unconfigured: string[];
  let schema: SchemaModel;
  try {
    schema = SchemaModel.fromFiles(config.schema, config.later, config.root);
    // Generated once: compared with the files on disk, and written as they are.
    const generated = generatedFiles(config, schema);
    files = generated.map((file) => file.path);
    stale = staleGeneratedFiles(config, schema, generated);
    if (!options.check) writeSchemaModule(config, schema, generated);
    unconfigured = unconfiguredScalars(schema, config.scalars);
  } catch (error) {
    throw new UsageError((error as Error).message, 'config');
  }
  const converted = convertedScalarsNote(schema, config.scalars);
  const warning = config.graphcache ? graphcacheVersionDiagnostic(config.root) : undefined;
  const diagnostics = warning ? [warning] : [];
  // The operations snapshot: when the project keeps one, or --snapshot asks for it the first time.
  if (options.snapshot && !config.snapshot) throw new UsageError('--snapshot: the config turns the operations snapshot off (snapshot: false).', 'config');
  const snapshot = options.snapshot || snapshotFile(config) ? await codegenSnapshot(context, options.config, options.check ?? false, schema) : undefined;
  // --check: a generated file that differs, or a snapshot that could not be compared, is an error, for CI.
  // A module that does not parse fails codegen too: the snapshot would be made from a guess of its reads.
  if (snapshot?.unparsable) diagnostics.push(...snapshot.unparsable);
  const ok = (!options.check || (!stale.length && !snapshot?.stale && !snapshot?.skipped)) && !snapshot?.unparsable;
  if (context.json) {
    context.emit({
      ok,
      diagnostics: context.diagnostics(diagnostics),
      output: context.display(config.output),
      files: files.map((file) => context.display(file)),
      changed: options.check ? false : stale.length > 0 || !!snapshot?.written,
      ...(options.check ? { stale: [...stale.map((file) => context.display(file)), ...(snapshot?.stale ? [snapshot.file] : [])] } : {}),
      unconfiguredScalars: unconfigured,
      ...(converted ? { notes: [converted] } : {}),
      // (What does not parse is among the diagnostics.)
      ...(snapshot ? { snapshot: { ...snapshot, unparsable: undefined } } : {}),
    });
  } else {
    context.report(diagnostics);
    for (const file of files) {
      const changed = stale.includes(file);
      console.log(`${options.check ? (changed ? 'Out of date:' : 'Up to date:') : changed ? 'Wrote' : 'Up to date:'} ${context.display(file)}`);
    }
    if (snapshot?.skipped) context.log(`Not written: ${snapshot.file}: ${snapshot.skipped}`);
    else if (snapshot) console.log(`${options.check ? (snapshot.stale ? 'Out of date:' : 'Up to date:') : snapshot.written ? 'Wrote' : 'Up to date:'} ${snapshot.file}`);
    if (snapshot?.renamed) console.log(snapshot.renamed);
    if (options.check && (stale.length || snapshot?.stale)) console.log('Run "tactiql codegen" and commit what it writes.');
    const hint = scalarsHint(unconfigured);
    if (hint) console.log(hint);
    if (converted) context.log(`Note: ${converted}`);
  }
  return ok ? 0 : 1;
}
