import { spawnSync } from 'node:child_process';

/** Runs git in a directory, as an author of its own, and returns what it prints. */
export function git(cwd: string, ...args: string[]) {
  const result = spawnSync(
    'git',
    ['-c', 'user.name=tactiql', '-c', 'user.email=tactiql@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8' },
  );
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}
