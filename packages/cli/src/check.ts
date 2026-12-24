/**
 * `tactiql check`: what the compiler reports for the project or some modules, with `--fix` (the fixes applied) and
 * `--watch`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyFixes, convertedScalarsNote, SchemaModel, writeSchemaModule, type Diagnostic, type LinkedOperation, snapshotFile } from '@tactiql/compiler';
import { UsageError } from './errors.ts';
import { staleGuide, VERSION as CLI_VERSION } from './guide.ts';
import { runtimeInstall } from './runner.ts';
import { snapshotCheck } from './snapshot-check.ts';
import { checkWatch } from './watch.ts';
import { JSON_VERSION, type Position, Context, failedEnvelope } from './context.ts';
import type { CommandOptions } from './help.ts';
import { configPath, withCompiler, modules } from './project.ts';

interface FixedEntry {
  code: string;
  file: string;
  line: number;
  column: number;
  description: string;
  changed: string[];
}

/** A suggested fix `check --fix` left (TACTIQL1019's nearest field): where, and the edits that would apply it. */
interface SuggestedEntry {
  code: string;
  file: string;
  line: number;
  column: number;
  description: string;
  edits: { file: string; range: { start: Position; end: Position }; text: string }[];
}

/**
 * `tactiql check --fix`: the fixes of what check reports, applied and written, in rounds (a fix
 * whose edits overlap one taken in this round is reported again, at its new offsets, by the
 * next check). A round that changes the config file starts the compiler again from it, with
 * the schema module generated for it (signals: true changes what connect() returns). A suggested
 * fix (a guess, TACTIQL1019's nearest field) is not applied: each one the last check reports is
 * listed, with the edits that would apply it.
 */
async function fixProject(context: Context, configFile: string | undefined, args: string[]): Promise<{ fixed: FixedEntry[]; suggested: SuggestedEntry[] }> {
  const fixed: FixedEntry[] = [];
  let left: Diagnostic[] = [];
  let regenerate = false;
  for (let round = 0, restart = true; restart && round < 10;) {
    restart = false;
    await withCompiler(context, configFile, (compiler) => {
      if (regenerate) {
        writeSchemaModule(compiler.config, SchemaModel.fromFiles(compiler.config.schema, compiler.config.later, compiler.config.root));
        compiler.update({ changed: [compiler.config.output] });
        regenerate = false;
      }
      const files = args.length ? modules(context, compiler, args) : undefined;
      for (; round < 10; round++) {
        // The whole project's check adds the snapshot's diagnostic, as `tactiql check` reports it.
        const checked = compiler.check(files);
        const diagnostics = files ? checked.diagnostics : [...checked.diagnostics, ...snapshotCheck(compiler, checked, (file) => context.display(file))];
        const fixable = diagnostics.filter((diagnostic) => diagnostic.fix?.edits.length && !diagnostic.fix.suggested);
        left = diagnostics.filter((diagnostic) => diagnostic.fix?.edits.length && diagnostic.fix.suggested);
        const changes = applyFixes(fixable, (file) => readFileSync(file, 'utf8'));
        if (!changes.length) return;
        for (const { file, text } of changes) {
          writeFileSync(file, text);
          context.positions.forget(file);
        }
        // One line per fix, with every file it changed.
        const entries = new Map<string, FixedEntry>();
        for (const change of changes) {
          for (const fix of change.fixes) {
            const key = `${fix.code} ${fix.file}:${fix.line}:${fix.column}`;
            const entry = entries.get(key) ?? { code: fix.code, file: context.display(fix.file), line: fix.line, column: fix.column, description: fix.description, changed: [] };
            entry.changed.push(context.display(change.file));
            entries.set(key, entry);
          }
        }
        for (const entry of entries.values()) {
          fixed.push(entry);
          if (!context.json) context.log(`Fixed ${entry.code} at ${entry.file}:${entry.line}:${entry.column}: ${entry.description} (changed ${entry.changed.join(', ')})`);
        }
        const config = context.config.configFile;
        if (config && changes.some(({ file }) => file === config)) {
          regenerate = restart = true;
          round++;
          return;
        }
        compiler.update({ changed: changes.map(({ file }) => file) });
      }
    });
  }
  const { positions } = context;
  const suggested = left.map((diagnostic): SuggestedEntry => ({
    code: diagnostic.code,
    file: context.display(diagnostic.file),
    line: diagnostic.line,
    column: diagnostic.column,
    description: diagnostic.fix!.description,
    edits: diagnostic.fix!.edits.map((edit) => ({ file: context.display(edit.file), range: positions.range(edit.file, edit.start, edit.end), text: edit.text })),
  }));
  if (!context.json) {
    for (const entry of suggested) {
      context.log(`Left ${entry.code} at ${entry.file}:${entry.line}:${entry.column}: ${entry.description} (a suggestion: --fix does not apply it)`);
    }
    context.log(fixed.length ? `Applied ${fixed.length} fix(es)` : 'Nothing to fix');
  }
  return { fixed, suggested };
}

/** `, 3 operations only tests use, not in the manifest`, or nothing. */
export function testOnlySummary(operations: readonly LinkedOperation[]): string {
  const count = operations.filter((operation) => operation.test).length;
  return count ? ` (${count} operation${count === 1 ? '' : 's'} only tests use, not in the manifest)` : '';
}

/** `tactiql check [files...] [--fix] [--watch [--poll]]`: what the compiler reports, and the operations it makes. */
export async function checkCommand(context: Context, args: string[], options: CommandOptions): Promise<number> {
  if (options.watch) {
    if (args.length) throw new UsageError('--watch checks the whole project: pass no files.');
    if (options.fix) throw new UsageError('--fix and --watch do not go together: run check --fix once, then --watch.');
    const poll = options.poll === undefined ? undefined : Number(options.poll);
    if (poll !== undefined && !(Number.isInteger(poll) && poll >= 50)) throw new UsageError(`--poll takes a number of milliseconds, at least 50 (got "${options.poll}").`);
    const path = configPath(context, options.config);
    const watching = context;
    return checkWatch({
      json: context.json,
      color: context.color,
      get config() {
        return watching.config;
      },
      set config(config) {
        watching.config = config;
      },
      display: (file) => context.display(file),
      log: (message) => context.log(message),
      failure: (message, started) => failedEnvelope('config', message, null, started),
      envelope: (result, ok, started) => ({
        version: JSON_VERSION,
        ok,
        diagnostics: context.diagnostics(result.diagnostics),
        operations: result.operations.map((operation) => ({ name: operation.name, kind: operation.kind, id: operation.id, file: context.display(operation.file) })),
        durationMs: Math.round(performance.now() - started),
      }),
    }, path, { poll });
  }
  if (options.poll !== undefined) throw new UsageError('--poll goes with --watch: tactiql check --watch --poll.');
  const { fixed, suggested } = options.fix ? await fixProject(context, options.config, args) : { fixed: undefined, suggested: undefined };
  return withCompiler(context, options.config, (compiler) => {
    const files = args.length ? modules(context, compiler, args) : undefined;
    const checked = compiler.check(files);
    // The notes (TACTIQL1342) of what is checked: made only here and in a dev server, by place and line (and those
    // of operations elsewhere that land here: a definition's rows, see `checkedNotes`).
    const notes = compiler.checkedNotes(checked, files);
    const result = { ...checked, diagnostics: [...checked.diagnostics, ...notes] };
    // The whole project: its operations snapshot is what codegen would write (once it compiles).
    let diagnostics = result.diagnostics;
    let unkept: string | undefined;
    if (!files) {
      diagnostics = [...diagnostics, ...snapshotCheck(compiler, result, (file) => context.display(file))];
      const asked = compiler.config.snapshot;
      if (asked && !asked.explicit && !snapshotFile(compiler.config)) {
        unkept = `no operations snapshot: "tactiql codegen --snapshot" writes ${context.display(asked.file)} (every request, field by field, ` +
          'with where each field is read): commit it, and pull requests show what a change costs ("tactiql diff"). "snapshot: false" in the config stops this note.';
      }
    }
    const ok = context.report(diagnostics);
    // The topics of the agents' guide these files use, and a guide another version wrote.
    const topics = compiler.topics(files);
    const stale = staleGuide(context.config.root);
    // Object types the operations select without a key, once, where Graphcache stores objects by theirs.
    const keyless = compiler.keylessNote(result.operations);
    // Key fields that are enums or Booleans only: how few objects such a key tells apart.
    const finite = compiler.finiteKeysNotes();
    const note = stale && `${context.display(stale.file)} holds the tactiql guide of ${stale.version ? `version ${stale.version}` : 'an earlier version'}; ` +
      `this is ${CLI_VERSION}. Run "tactiql init --agents" to write this version's (topics printed by "tactiql agents" are always current).`;
    // What graphql-js says of the server's schema, once: documents are validated against it as it is.
    const problems = compiler.schema.problems;
    const invalid = problems.length ? `the server's schema has ${problems.length} problem${problems.length === 1 ? '' : 's'} graphql-js reports; ` +
      `TactiQL compiles against it as it is: ${problems.slice(0, 3).join(' ')}${problems.length > 3 ? ` (and ${problems.length - 3} more)` : ''}` : undefined;
    // TACTIQL1353: the package the generated module is in does not list the runtime it imports.
    const install = diagnostics.some((diagnostic) => diagnostic.code === 'TACTIQL1353' && diagnostic.recipe === 'install-runtime')
      ? runtimeInstall(compiler.config.output) : undefined;
    const converted = convertedScalarsNote(compiler.schema, compiler.config.scalars);
    const missing = install && `@tactiql/runtime is not a dependency of ${context.display(join(install.directory, 'package.json'))}, the package of ` +
      `${context.display(compiler.config.output)}, which imports it: run "${install.command}" there.`;
    const time = Math.round(performance.now() - context.started);
    if (context.json) {
      context.emit({
        ok,
        ...(fixed ? { fixed } : {}),
        ...(suggested?.length ? { suggested } : {}),
        topics,
        ...(missing || note || unkept || invalid || converted || keyless || finite.length ? { notes: [missing, invalid, converted, note, unkept, keyless, ...finite].filter(Boolean) } : {}),
        diagnostics: context.diagnostics(diagnostics),
        operations: result.operations.map((operation) => ({
          name: operation.name,
          kind: operation.kind,
          id: operation.id,
          file: context.display(operation.file),
          // Only tests start it: not in the persisted manifest.
          ...(operation.test ? { test: true } : {}),
        })),
        // Operations elsewhere that the modules' reads are part of.
        ...(files ? {
          feeds: result.fed.map((operation) => ({
            name: operation.name,
            kind: operation.kind,
            id: operation.id,
            file: context.display(operation.file),
          })),
        } : {}),
      });
    } else {
      if (ok) console.log(`${result.operations.length} operation(s) OK${testOnlySummary(result.operations)}`);
      for (const operation of result.fed) {
        console.log(`Reads here are fetched by ${operation.kind} ${operation.name} in ${context.display(operation.file)}`);
      }
      if (missing) context.log(`Note: ${missing}`);
      if (invalid) context.log(`Note: ${invalid}`);
      if (converted) context.log(`Note: ${converted}`);
      if (note) context.log(`Note: ${note}`);
      if (unkept) context.log(`Note: ${unkept}`);
      if (keyless) context.log(`Note: ${keyless}`);
      for (const each of finite) context.log(`Note: ${each}`);
      context.log(`Checked ${files ? `${files.length} module(s)` : 'the project'} in ${time}ms`);
      if (topics.length) console.log(`More on what these files use: ${topics.map((topic) => `\`tactiql agents ${topic}\``).join(', ')}`);
    }
    return ok ? 0 : 1;
  });
}
