import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { registry, TOPIC_NAMES, TOPICS, type CodeInfo, type Topic } from '@tactiql/compiler';
import { runnable, runner } from './runner.ts';

const TEMPLATE = new URL('../agents.md', import.meta.url);
/** One file per topic, next to agents.md. */
const TOPIC_DIR = new URL('../topics/', import.meta.url);

/** The version of the CLI: the guide it prints is this version's. */
export const VERSION: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

export const END = '<!-- tactiql:end -->';
/** The start marker as written, with the version of the guide between the markers. */
const startMarker = (version: string) => `<!-- tactiql:start ${version} -->`;
/** A start marker of any version (none: written before markers carried one). */
const START_PATTERN = /<!-- tactiql:start(?: (\S+))? -->/;

/** A table cell: one line, no pipes. */
const cell = (text: string) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();

/** One row per code: what it means and the rule whatever the cause; `tactiql explain <code>` has a recipe per cause. */
function row(code: string, info: CodeInfo): string {
  return `| ${code} | ${cell(info.title)} | ${cell(info.rule)} |`;
}

/** How npm runs the installed CLI without ever downloading a package; `runner(directory)` gives the project's own. */
export const NPM_FORM = 'npx --no -- tactiql';

/** Where and how to run the commands the guide names; `form` is the project's (`runner`), in which they are written. */
export function runSentence(form: string): string {
  return `Run the commands below as written, in the package that has \`tactiql.config.*\` (a monorepo's app, not its root): \`${form} <command>\` runs the installed CLI and never downloads one. ` +
    'Never plain `npx tactiql`: where `@tactiql/cli` is not installed, it downloads and runs an unrelated package of that name.\n';
}

/** One line per topic: the task, what goes wrong without it, and the command that prints it. */
export function topicList(): string {
  return TOPIC_NAMES.map((topic) => `- ${TOPICS[topic].task} → \`tactiql agents ${topic}\``).join('\n') + '\n';
}

/** One topic's text. */
export function topicGuide(topic: Topic): string {
  return readFileSync(new URL(`${topic}.md`, TOPIC_DIR), 'utf8');
}

/** One topic as `tactiql agents <topic>` prints it: where to run its commands first, as the guide says it. */
export function topicAlone(topic: Topic, form = NPM_FORM): string {
  // At the start of its first paragraph (after the heading and a blank line): no line more than the file.
  const text = topicGuide(topic);
  const start = text.indexOf('\n\n') + 2;
  return `${text.slice(0, start)}${runSentence(form).trimEnd()} ${text.slice(start)}`;
}

/**
 * The guide for coding agents: the hand-written part shipped with the CLI, with the
 * index of topics at its top and a table of every diagnostic generated from the registry,
 * so neither can drift from what the CLI knows.
 */
export function agentGuide(form = NPM_FORM): string {
  const template = readFileSync(TEMPLATE, 'utf8');
  const rows = Object.entries(registry)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([code, info]) => row(code, info));
  return template
    .replace(' <!-- tactiql:run -->', ` ${runSentence(form).trimEnd()}`)
    .replace('<!-- tactiql:topics -->\n', topicList())
    .replace('<!-- tactiql:recipes -->', ['| Code | Meaning | Rule |', '| --- | --- | --- |', ...rows].join('\n'));
}

/** The guide and every topic, each once. */
export function fullGuide(form = NPM_FORM): string {
  return [agentGuide(form), ...TOPIC_NAMES.map(topicGuide)].map((part) => part.trimEnd()).join('\n\n') + '\n';
}

/**
 * Writes the guide into an AGENTS.md between markers, replacing an earlier copy, with every command in
 * the form of the project it is in (`runner`). Returns whether it existed.
 */
export function writeAgentsFile(file: string): 'created' | 'updated' | 'appended' {
  const form = runner(dirname(file));
  const section = `${startMarker(VERSION)}\n${runnable(agentGuide(form), form).trimEnd()}\n${END}\n`;
  if (!existsSync(file)) {
    writeFileSync(file, section);
    return 'created';
  }
  const current = readFileSync(file, 'utf8');
  const match = START_PATTERN.exec(current);
  const end = match ? current.indexOf(END, match.index) : -1;
  if (match && end !== -1) {
    writeFileSync(file, current.slice(0, match.index) + section + current.slice(end + END.length).replace(/^\n/, ''));
    return 'updated';
  }
  writeFileSync(file, `${current.trimEnd()}\n\n${section}`);
  return 'appended';
}

/** The files an agent reads its instructions from. */
const GUIDE_FILES = ['AGENTS.md', 'CLAUDE.md'];

/**
 * The first AGENTS.md (or CLAUDE.md) from `from` up to the repository's root whose tactiql
 * section another version wrote (or one before sections carried their version), with that
 * version: what `tactiql check` notes.
 */
export function staleGuide(from: string): { file: string; version: string | undefined } | undefined {
  for (let directory = from; ; directory = dirname(directory)) {
    for (const name of GUIDE_FILES) {
      const file = join(directory, name);
      if (!existsSync(file)) continue;
      let text: string;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      const match = START_PATTERN.exec(text);
      if (!match) continue;
      return match[1] === VERSION ? undefined : { file, version: match[1] };
    }
    if (existsSync(join(directory, '.git')) || dirname(directory) === directory) return undefined;
  }
}
