import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { registry, type CodeInfo } from '@nogql/compiler';

const TEMPLATE = new URL('../agents.md', import.meta.url);

export const START = '<!-- nogql:start -->';
export const END = '<!-- nogql:end -->';

/** The first sentence of an explanation: why the rule exists, in short. */
const firstSentence = (text: string) => /^.*?\.(?=\s|$)/.exec(text)?.[0] ?? text;

function recipe(code: string, info: CodeInfo): string {
  const [first] = info.recipes;
  const lines = [`**${code}: ${info.title}.** ${firstSentence(info.explanation)}${first ? ` Fix: ${first.title.toLowerCase()}.` : ''}`];
  const prefix = (text: string, mark: string) => text.split('\n').map((line) => `${mark} ${line}`);
  if (first) lines.push('', '```diff', ...prefix(first.before, '-'), ...prefix(first.after, '+'), '```');
  return lines.join('\n');
}

/**
 * The guide for coding agents: the hand-written part shipped with the CLI, and a recipe
 * per diagnostic generated from the registry, so the two cannot drift apart.
 */
export function agentGuide(): string {
  const template = readFileSync(TEMPLATE, 'utf8');
  const recipes = Object.entries(registry).map(([code, info]) => recipe(code, info)).join('\n\n');
  return template.replace('<!-- nogql:recipes -->', recipes);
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
