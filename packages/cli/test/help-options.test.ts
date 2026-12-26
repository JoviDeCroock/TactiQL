/**
 * What `tactiql <command> --help` prints is what the command takes: every option in its usage line
 * and its options block is one its parser accepts (`optionsTaken`), for every command the
 * top-level help lists. The language server takes only `--stdio`: a help that offered `--json`
 * there sent the server out with exit code 2.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { optionsTaken } from '../dist/index.js';
import { runCli } from './in-process.ts';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-help-options-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The options a help names: in its usage line and its options block, not in the prose around them. */
function printed(help: string): string[] {
  // The usage line names the command as this directory runs it (`npx --no -- tactiql`): only what follows `tactiql` is the command's.
  const usage = help.split('\n')[0]!.replace(/(?:npx --no --|pnpm exec|yarn|bunx --no-install) tactiql\b/g, 'tactiql');
  const block = help.split('\nOptions:\n')[1]?.split('\n\n')[0] ?? '';
  return [
    ...new Set([...`${usage}\n${block}`.matchAll(/(?<![\w-])(--[a-z][a-z-]*|-h)(?![\w-])/g)].map((match) => match[1]!)),
  ].sort();
}

describe("the options each command's help prints", async () => {
  const top = await runCli(scratch, ['--help']);
  const commands = [
    ...top.stdout
      .split('\nCommands:\n')[1]!
      .split('\n\n')[0]!
      .matchAll(/^ {2}(\S+)/gm),
  ].map((match) => match[1]!);

  it.each(commands)('are all taken by tactiql %s', async (command) => {
    const { stdout, status } = await runCli(scratch, [command, '--help']);
    expect(status).toBe(0);
    const options = printed(stdout);
    expect(options).toContain('--help');
    expect(options.filter((option) => !optionsTaken(command).includes(option))).toEqual([]);
  });

  it('of tactiql lsp are --stdio and --help only', async () => {
    expect(printed((await runCli(scratch, ['lsp', '--help'])).stdout)).toEqual(['--help', '--stdio', '-h']);
  });
});
