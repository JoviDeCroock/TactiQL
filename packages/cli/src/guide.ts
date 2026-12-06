import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { registry, type CodeInfo } from '@nogql/compiler';

const TEMPLATE = new URL('../agents.md', import.meta.url);

export const START = '<!-- nogql:start -->';
export const END = '<!-- nogql:end -->';

/** A table cell: one line, no pipes. */
const cell = (text: string) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();

/** One row per code: what it means and the first fix; `nogql explain <code>` has the rest. */
function row(code: string, info: CodeInfo): string {
  const [first] = info.recipes;
  return `| ${code} | ${cell(info.title)} | ${first ? cell(first.title) : ''} |`;
}

/**
 * The guide for coding agents: the hand-written part shipped with the CLI, and a table
 * of every diagnostic generated from the registry, so the two cannot drift apart.
 */
export function agentGuide(): string {
  const template = readFileSync(TEMPLATE, 'utf8');
  const rows = Object.entries(registry)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([code, info]) => row(code, info));
  return template.replace('<!-- nogql:recipes -->', ['| Code | Meaning | Fix |', '| --- | --- | --- |', ...rows].join('\n'));
}

/** Writes the guide into an AGENTS.md between markers, replacing an earlier copy. Returns whether it existed. */
export function writeAgentsFile(file: string): 'created' | 'updated' | 'appended' {
  const section = `${START}\n${agentGuide().trimEnd()}\n${END}\n`;
  if (!existsSync(file)) {
    writeFileSync(file, section);
    return 'created';
  }
  const current = readFileSync(file, 'utf8');
  const start = current.indexOf(START);
  const end = current.indexOf(END, start);
  if (start !== -1 && end !== -1) {
    writeFileSync(file, current.slice(0, start) + section + current.slice(end + END.length).replace(/^\n/, ''));
    return 'updated';
  }
  writeFileSync(file, `${current.trimEnd()}\n\n${section}`);
  return 'appended';
}
