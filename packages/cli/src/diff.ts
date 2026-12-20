/**
 * `tactiql diff [--base <ref>]`: what a change costs on the network, against the base branch.
 * The base's operations are its committed snapshot, read with `git show` (no second
 * checkout, no install); the working tree's are compiled. Without a snapshot at the base it
 * says so and how to get one, and compares nothing. With modules given (`tactiql diff src/TodoItem.tsx`), only the
 * operations an edit of them concerns (`concerning`): what that edit costs, every change, from the same whole check.
 */
import { spawnSync } from 'node:child_process';
import { relative, resolve, sep } from 'node:path';
import {
  CHANGE_KINDS,
  changesOfKinds,
  concerning,
  diffJson,
  diffSnapshots,
  formatDiff,
  formatDiffMarkdown,
  parseSnapshot,
  snapshotOf,
  type Compiler,
  type DiffBase,
} from '@tactiql/compiler';
import { UsageError } from './errors.ts';
import type { Context } from './index.ts';

export interface DiffOptions {
  base?: string | undefined;
  markdown?: boolean | undefined;
  failOn?: string | undefined;
  /** The modules whose operations to compare (absolute paths); all of them when absent. */
  files?: readonly string[] | undefined;
}

function git(cwd: string, ...args: string[]): string | undefined {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return result.status === 0 ? result.stdout : undefined;
}

/** The branch a pull request goes into: origin/HEAD, else the first of origin/main, origin/master, main, master. */
function defaultRef(cwd: string): string | undefined {
  const head = git(cwd, 'symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD')?.trim();
  if (head) return head.replace(/^refs\/remotes\//, '');
  return ['origin/main', 'origin/master', 'main', 'master'].find((ref) => git(cwd, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`) !== undefined);
}

/** The commit to compare with: where this branch left `ref` (its merge base), or `ref` itself when they share none. */
export function resolveBase(cwd: string, ref: string | undefined): DiffBase {
  if (git(cwd, 'rev-parse', '--show-toplevel') === undefined) throw new UsageError(`${cwd} is not in a git repository: tactiql diff reads the base's snapshot with git show.`);
  const name = ref ?? defaultRef(cwd);
  if (!name) throw new UsageError('No base branch found (origin/HEAD, origin/main, origin/master, main, master): name one with --base <ref>.');
  const commit = git(cwd, 'rev-parse', '--verify', '--quiet', `${name}^{commit}`)?.trim();
  if (!commit) throw new UsageError(`--base ${name} is not a commit git knows. Fetch it (git fetch origin) or name another with --base <ref>.`);
  const mergeBase = git(cwd, 'merge-base', 'HEAD', commit)?.trim();
  return { ref: name, commit: mergeBase || commit, mergeBase: !!mergeBase };
}

/**
 * The operations snapshot at the base, as `tactiql diff` compares with it: `git show` of the file at the merge base
 * with `ref` (the base branch when none is named); `text` undefined when the base has no snapshot. Throws outside a git
 * repository, or when no base is found.
 */
export function baseSnapshot(root: string, snapshotFile: string, ref?: string): { base: DiffBase; top: string; path: string; text: string | undefined } {
  const base = resolveBase(root, ref);
  const top = git(root, 'rev-parse', '--show-toplevel')!.trim();
  const path = relative(top, snapshotFile).split(sep).join('/');
  return { base, top, path, text: git(top, 'show', `${base.commit}:${path}`) };
}

/** The commit checked out in a directory's repository; undefined outside one, or before its first commit. */
export function headOf(root: string): string | undefined {
  return git(root, 'rev-parse', '--verify', '--quiet', 'HEAD')?.trim() || undefined;
}

export function diffCommand(context: Context, compiler: Compiler, options: DiffOptions): number {
  const config = compiler.config;
  if (!config.snapshot) throw new UsageError('The config turns the operations snapshot off (snapshot: false): tactiql diff compares snapshots.');
  const kinds = options.failOn ? options.failOn.split(',').map((kind) => kind.trim()).filter(Boolean) : [];
  const unknown = kinds.filter((kind) => !(CHANGE_KINDS as readonly string[]).includes(kind));
  if (unknown.length) throw new UsageError(`--fail-on: unknown kind ${unknown.join(', ')}. Kinds: ${CHANGE_KINDS.join(', ')}.`);
  if (options.markdown && context.json) throw new UsageError('--markdown and --json: pick one.');

  const { base, top, path, text } = baseSnapshot(config.root, config.snapshot.file, options.base);
  const at = `${base.ref}${base.mergeBase ? ` (merge base ${base.commit.slice(0, 9)})` : ` (${base.commit.slice(0, 9)})`}`;
  if (text === undefined) {
    const note = `The base, ${at}, has no ${path}: there is nothing to compare with. ` +
      `Run "tactiql codegen --snapshot", commit ${path} and merge it into ${base.ref}; from then on tactiql diff says what each change costs.`;
    if (context.json) context.emit({ ok: true, diagnostics: [], base: { ...base, snapshot: null }, operations: [], note });
    else if (options.markdown) console.log(`**tactiql diff**: ${note}`);
    else console.log(note);
    return 0;
  }

  const result = compiler.check();
  if (!context.report(result.diagnostics)) {
    if (context.json) context.emit({ ok: false, diagnostics: result.diagnostics.map((diagnostic) => context.diagnostic(diagnostic)) });
    else context.log('tactiql diff compares the operations of a project that compiles: fix the errors first.');
    return 1;
  }
  // A renamed operation: the project's other files of its file's base name; those new since the base where any is.
  // (Each file is looked up in the base commit once, however many renamed operations name it.)
  const inBase = new Map<string, boolean>();
  const existed = (other: string) => {
    let found = inBase.get(other);
    if (found === undefined) inBase.set(other, found = git(top, 'cat-file', '-e', `${base.commit}:${relative(top, resolve(config.root, other)).split(sep).join('/')}`) !== undefined);
    return found;
  };
  const namesakes = (file: string) => {
    const others = compiler.namesakesOf(resolve(config.root, file)).map((other) => relative(config.root, other).split(sep).join('/'));
    const added = others.filter((other) => !existed(other));
    return added.length ? added : others;
  };
  const before = parseSnapshot(text);
  const whole = diffSnapshots(before, snapshotOf(compiler, result.operations), namesakes);
  const files = options.files?.length ? options.files : undefined;
  const concerns = files && concerning(compiler, result.operations, before, files).concerns;
  const diff = concerns ? { operations: whole.operations.filter(concerns) } : whole;
  const shown = files?.map((file) => context.display(file));
  const failing = changesOfKinds(diff, kinds);
  if (context.json) {
    context.emit({
      ok: failing.length === 0,
      diagnostics: [],
      ...(shown ? { files: shown } : {}),
      ...diffJson(diff, base),
      ...(kinds.length ? { failOn: kinds, failing: failing.length } : {}),
    });
  } else {
    process.stdout.write(options.markdown ? formatDiffMarkdown(diff, base, shown) : formatDiff(diff, base, shown));
    if (failing.length) context.log(`${failing.length} change(s) of a kind --fail-on names (${kinds.join(', ')}).`);
  }
  return failing.length ? 1 : 0;
}
