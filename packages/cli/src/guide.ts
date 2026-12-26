import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { registry, TOPIC_NAMES, TOPICS, type CodeInfo, type Topic } from '@tactiql/compiler';

const TEMPLATE = new URL('../agents.md', import.meta.url);
/** One file per topic, next to agents.md. */
const TOPIC_DIR = new URL('../topics/', import.meta.url);

/** The version of the CLI: the guide it prints is this version's. */
export const VERSION: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/** The end marker of the section `init` writes into AGENTS.md (`agent-files.ts`). */
export const END = '<!-- tactiql:end -->';
/**
 * A whole section: a start marker (with the version that wrote it and a hash of its text; earlier ones had the
 * version alone, or neither) and the first end marker after it, with no other start between. Each is a line of its
 * own: a sentence that names one is not one, and what follows a start whose end was deleted is the user's.
 */
const SECTION = /^<!-- tactiql:start(?: (\S+))?(?: ([0-9a-f]{16}))? -->[ \t]*\r?\n((?:(?!^<!-- tactiql:start)[^])*?)^<!-- tactiql:end -->[ \t]*(?=\r?$)/m;

export interface Section {
  index: number;
  length: number;
  version: string | undefined;
  body: string;
  /** Someone changed it since `init` wrote it. */
  changed: boolean;
}

/** A fenced code block: up to the line that closes it with the same character, or the end of the text. */
const FENCE = /^ {0,3}(?:(`{3,})[^`\n]*\n(?:[^]*?^ {0,3}\1`*[ \t]*\r?$|[^]*)|(~{3,})[^\n]*\n(?:[^]*?^ {0,3}\2~*[ \t]*\r?$|[^]*))/gm;
/** `text` with its fenced blocks blanked, line ends and length kept: a marker or an import in an example is none. */
export const withoutFences = (text: string): string => text.replace(FENCE, (block) => block.replace(/[^\r\n]/g, ' '));
/** The whole guide that `init --agents` wrote, before sections had a hash: its title first and its table of codes last. */
const OLD_GUIDE = /^\s*# tactiql: guide [^]*\n\| `?TACTIQL\d+[^\n]*\|\s*$/;

/** The section in a file of instructions, if it has a whole one. */
export function findSection(text: string): Section | undefined {
  // A byte order mark is part of the first line, not of a marker on it.
  const from = text.startsWith('\uFEFF') ? 1 : 0;
  const match = SECTION.exec(withoutFences(text.slice(from)));
  if (!match) return undefined;
  const index = from + match.index;
  const start = index + match[0].indexOf('\n') + 1;
  const body = text.slice(start, start + match[3]!.length);
  return { index, length: match[0].length, version: match[1], body, changed: match[2] ? hashOf(body) !== match[2] : !OLD_GUIDE.test(body) };
}

/**
 * A hash of a text whatever its line ends and wrapping, which a formatter changes: with it, what `init` wrote says
 * whether someone has changed it since. Then it is theirs, and `init` leaves it alone.
 */
export const hashOf = (text: string): string => createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);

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

/** The files an agent reads its instructions from. */
const GUIDE_FILES = ['AGENTS.md', 'CLAUDE.md', join('.claude', 'CLAUDE.md')];

/**
 * The first AGENTS.md (or CLAUDE.md) from `from` up to the repository's root whose tactiql
 * section another version wrote (or one before sections carried their version), with that
 * version: what `tactiql check` notes. Not one the user changed since: it is theirs, and `init` would leave it.
 */
export function staleGuide(from: string): { file: string; version: string | undefined } | undefined {
  for (let directory = from; ; directory = dirname(directory)) {
    let current = false;
    for (const name of GUIDE_FILES) {
      const file = join(directory, name);
      if (!existsSync(file)) continue;
      let text: string;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      const section = findSection(text);
      if (!section) continue;
      if (section.version !== VERSION && !section.changed) return { file, version: section.version };
      current = true;
    }
    if (current) return undefined;
    if (existsSync(join(directory, '.git')) || dirname(directory) === directory) return undefined;
  }
}
