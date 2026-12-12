/**
 * An option form the README or the guide (docs/guide) names in its prose, in inline code
 * (`refetch: false`, `remove: { from, value }`, `{ __typename: 'Todo', id }`), is shown in a block
 * that compiles: snippets.test.ts compiles those blocks with tactiql and type-checks them with the
 * real runtime's types, so a form the prose names and no block shows is a form nothing checks.
 *
 * A form must appear in a compiled block (```ts or ```tsx, not `fragment` or `error`) of its own
 * section (`## `), or of a section of the guide the sentence that names it links to (a reference
 * to where the guide shows it: the test follows the link; guide-links.test.ts checks the anchor);
 * a section that compiles no block (a table of codes, an index) may show it in any section. A
 * form is matched by shape: an object by the keys it names (`{ from, value }` holds
 * for any `from` and `value`; `...` or `…` for any value), a string or a boolean as written, a
 * name (`todo`, `feed`) for any value read from data, a longer expression as written.
 *
 * FORMS lists what the reader can check this test finds. NOT_SHOWN lists the forms no block shows
 * yet, by file: a form the prose adds without a block fails here, and so does a form of NOT_SHOWN
 * a block now shows (take it off the list).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** What inline code names an option form: an option of a mutation, a subscription or the config, or an object by its type. */
const FORM = /^\{?\s*(context|optimistic|patch|refetch|remove|insert|into|from|value|edge|at|pause)\??:\s|^\{\s*__typename:/;
/** Inline code that reads as a form and is not one: the request log's words for a reason (`refetch: retry`, `refetch: ['Ticket'] names Ticket`), a type (`{ value: Row }`). */
const NOT_OPTIONS = new Set(['refetch: retry', "refetch: ['Ticket'] names Ticket", '{ value: Row }']);

/** The forms no compiled block shows yet, by file. */
const NOT_SHOWN: Record<string, readonly string[]> = {
  'docs/guide/adopting.md': [
    "{ refetch: ['Todo'] }",
    "refetch: false",
  ],
  'docs/guide/costs.md': [
    "refetch: false",
    "refetch: ['Type']",
    "refetch: { Board: 'board' }",
  ],
  'docs/guide/definitions.md': [
    "insert: { into: shown }",
    "remove: { from: shown }",
  ],
  'docs/guide/errors.md': [
    "edge: { starredAt }",
    "refetch: { Type: 'field' }",
    "at: 'start'",
    "refetch: { Board: 'board' }",
    "refetch: false",
    "refetch: ['Comment']",
    "remove: true",
    "refetch: ['Label']",
  ],
  'docs/guide/mutations.md': [
    "refetch: false",
    "insert: { into, value, at }",
    "at: 'start'",
    "into: data.messages",
    "into: current.data.value!",
    "refetch: []",
    "refetch: ['User']",
    "insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer, edge: { starredAt: new Date().toISOString() } }",
    "refetch: ['Comment']",
    "refetch: ['Label']",
    "remove: true",
    "refetch: ['Todo']",
    "refetch: ['Type']",
  ],
  'docs/guide/pagination.md': [
    "refetch: false",
    "at: 'start'",
    "refetch: { Board: 'board' }",
    "remove: { from: feed }",
  ],
  'docs/guide/queries.md': [
    "insert: { into: feed }",
    "refetch: false",
    "insert: { into }",
  ],
  'docs/guide/server.md': [
    "{ refetch: ['Todo'] }",
  ],
  'docs/guide/testing.md': [
    "refetch: false",
  ],
};

// A tolerant reader of values: enough of TypeScript's expression syntax to tell an object, an
// array, a string, a boolean or another expression apart, and an object's keys.
const OPEN: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/** The end of the value starting at `i`: the first `,` `;` or closing bracket at its depth, past strings, brackets and comments. */
function valueEnd(text: string, i: number): number {
  const stack: string[] = [];
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (c === "'" || c === '"' || c === '`') {
      i = stringEnd(text, i);
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      i = text.indexOf('\n', i);
      if (i < 0) return text.length;
      continue;
    }
    if (OPEN[c]) stack.push(OPEN[c]!);
    else if (c === ')' || c === ']' || c === '}') {
      if (!stack.length) return i;
      stack.pop();
    } else if ((c === ',' || c === ';') && !stack.length) return i;
  }
  return i;
}

/** The index of the bracket that closes the one at `i`. */
function closing(text: string, i: number): number {
  for (let at = i + 1; at < text.length;) {
    const end = valueEnd(text, at);
    if (end >= text.length || ')]}'.includes(text[end]!)) return end;
    at = end + 1;
  }
  return text.length;
}

function stringEnd(text: string, i: number): number {
  const quote = text[i];
  for (i++; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (quote === '`' && text[i] === '$' && text[i + 1] === '{') {
      i = closing(text, i + 1);
      continue;
    }
    if (text[i] === quote) return i;
  }
  return i;
}

type Shape =
  | { kind: 'any' }
  | { kind: 'object'; entries: Entry[] }
  | { kind: 'array'; items: Shape[] }
  | { kind: 'string' | 'boolean' | 'expression'; text: string };
type Entry = { spread: true } | { other: string } | { key: string; shorthand: true } | { key: string; value: Shape };

const ANY = /^(\.\.\.|…)$/;

function shape(raw: string): Shape {
  const text = raw.trim();
  if (ANY.test(text)) return { kind: 'any' };
  if (text.startsWith('{') && closing(text, 0) === text.length - 1) return { kind: 'object', entries: split(text.slice(1, -1)).map(entry) };
  if (text.startsWith('[') && closing(text, 0) === text.length - 1) return { kind: 'array', items: split(text.slice(1, -1)).map(shape) };
  if (/^'[^']*'$|^"[^"]*"$/.test(text)) return { kind: 'string', text: text.slice(1, -1) };
  if (text === 'true' || text === 'false') return { kind: 'boolean', text };
  return { kind: 'expression', text: text.replace(/\s+/g, ' ') };
}

function split(text: string): string[] {
  const parts: string[] = [];
  for (let i = 0; i < text.length;) {
    const end = valueEnd(text, i);
    if (text.slice(i, end).trim()) parts.push(text.slice(i, end).trim());
    i = end + 1;
  }
  return parts;
}

function entry(part: string): Entry {
  if (ANY.test(part) || part.startsWith('...')) return { spread: true };
  const named = /^(['"]?)([\w$]+)\1\??\s*:\s*([\s\S]*)$/.exec(part);
  if (named) return { key: named[2]!, value: shape(named[3]!) };
  if (/^[\w$]+$/.test(part)) return { key: part, shorthand: true };
  return { other: part.replace(/\s+/g, ' ') };
}

/** Whether the code's value `code` has the form's shape `form`. */
function covers(form: Shape, code: Shape): boolean {
  if (form.kind === 'any') return true;
  if (form.kind === 'expression') {
    // A name stands for any value read from data; a longer expression is shown as written.
    if (/^[\w$]+$/.test(form.text)) return code.kind === 'expression';
    return code.kind === 'expression' && code.text === form.text;
  }
  if (form.kind !== code.kind) return false;
  if (form.kind === 'string' || form.kind === 'boolean') return form.text === (code as { text: string }).text;
  if (form.kind === 'array') {
    const items = (code as { items: Shape[] }).items;
    return form.items.length ? form.items.every((item) => items.some((each) => covers(item, each))) : !items.length;
  }
  if (form.kind !== 'object' || code.kind !== 'object') return false;
  const entries = code.entries;
  return form.entries.every((each) => {
    if ('spread' in each) return true;
    if ('other' in each) return false;
    const found = entries.find((one) => 'key' in one && one.key === each.key) as Extract<Entry, { key: string }> | undefined;
    if (!found) return false;
    if ('shorthand' in each) return true;
    return covers(each.value, 'shorthand' in found ? { kind: 'expression', text: found.key } : found.value);
  });
}

/** A form as the prose writes it: `key: value`, `{ key: value }`, or an object by its type (`{ __typename: … }`). */
function parse(text: string): { key?: string; value: Shape } | undefined {
  const whole = shape(text);
  if (whole.kind === 'object' && whole.entries.length === 1) {
    const only = whole.entries[0]!;
    if ('key' in only && only.key !== '__typename') return { key: only.key, value: 'shorthand' in only ? { kind: 'any' } : only.value };
  }
  if (whole.kind === 'object') return { value: whole };
  const named = /^([\w$]+)\??\s*:\s*([\s\S]*)$/.exec(text.trim());
  return named ? { key: named[1]!, value: shape(named[2]!) } : undefined;
}

/** Whether the code shows the form: an option of that name whose value has its shape, or an object that has it. */
function shows(code: string, form: { key?: string; value: Shape }): boolean {
  if (form.key) {
    for (const match of code.matchAll(new RegExp(`(?<![\\w$.])${form.key}\\??\\s*:\\s*`, 'g'))) {
      const start = match.index + match[0].length;
      if (covers(form.value, shape(code.slice(start, valueEnd(code, start))))) return true;
    }
    // `{ into, value }` passes a name of the option's own.
    if (form.value.kind === 'any' || (form.value.kind === 'expression' && form.value.text === form.key)) {
      return new RegExp(`[{,]\\s*${form.key}\\s*[,}]`).test(code);
    }
    return false;
  }
  for (const match of code.matchAll(/\{/g)) {
    if (covers(form.value, shape(code.slice(match.index, closing(code, match.index) + 1)))) return true;
  }
  return false;
}

/** The code of the blocks of some markdown that compile: ```ts and ```tsx without an info string. */
const compiled = (markdown: string) =>
  [...markdown.matchAll(/```(tsx|ts)([^\n]*)\n([\s\S]*?)```/g)].filter((block) => !block[2]!.trim()).map((block) => block[3]!).join('\n');

/** The README and every file of the guide, by `## ` section, with the code of the blocks that compile. */
const files = ['README.md', ...readdirSync(join(repo, 'docs', 'guide')).filter((name) => name.endsWith('.md')).sort().map((name) => `docs/guide/${name}`)];
const texts = new Map(files.map((file) => [file, readFileSync(join(repo, file), 'utf8')]));
const sections = files.flatMap((file) =>
  texts.get(file)!.split(/\n(?=## )/).map((text) => ({ file, prose: text.replace(/```[\s\S]*?```/g, ''), code: compiled(text) })),
);
const everywhere = sections.map((section) => section.code).join('\n');

/** GitHub's anchor of each heading of a markdown document, with the heading's level, by where it starts. */
function headingsOf(markdown: string): { anchor: string; level: number; at: number }[] {
  const seen = new Map<string, number>();
  const unfenced = markdown.replace(/```[\s\S]*?```/g, (block) => ' '.repeat(block.length));
  return [...unfenced.matchAll(/^(#{1,6}) (.+)$/gm)].map((match) => {
    const base = match[2]!.replace(/`/g, '').replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').toLowerCase().replace(/ /g, '-');
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { anchor: count ? `${base}-${count}` : base, level: match[1]!.length, at: match.index };
  });
}

/** The compiled code of what a link of `file` names in the guide: the heading's section (to the next heading of its level or above), or the whole file. */
function linked(file: string, url: string): string {
  if (/^[a-z]+:/i.test(url)) return '';
  const [path, anchor] = url.split('#') as [string, string | undefined];
  const target = path ? relative(repo, normalize(join(repo, dirname(file), path))) : file;
  const text = texts.get(target);
  if (!text) return '';
  if (!anchor) return compiled(text);
  const headings = headingsOf(text);
  const index = headings.findIndex((heading) => heading.anchor === anchor);
  if (index < 0) return '';
  const end = headings.slice(index + 1).find((heading) => heading.level <= headings[index]!.level);
  return compiled(text.slice(headings[index]!.at, end?.at));
}

/** The sentence of `prose` around `at`: from the end of the one before (a full stop and a capital, a blank line, a list item) to the start of the next. */
function sentenceAt(prose: string, at: number): string {
  const boundary = /[.!?](?=\s+[A-Z(`[])|\n\s*\n|\n\s*[-|] /g;
  let start = 0;
  let end = prose.length;
  for (const match of prose.matchAll(boundary)) {
    if (match.index < at) start = match.index + match[0].length;
    else {
      end = match.index;
      break;
    }
  }
  return prose.slice(start, end);
}

const found = sections.flatMap((section) =>
  [...section.prose.matchAll(/`([^`\n]+)`/g)]
    .filter((match) => FORM.test(match[1]!) && !NOT_OPTIONS.has(match[1]!))
    .map((match) => ({
      ...section,
      text: match[1]!,
      links: [...sentenceAt(section.prose, match.index).matchAll(/\]\(([^)\s]+)\)/g)].map((link) => linked(section.file, link[1]!)),
    })),
);

it('finds the option forms the prose of the README and the guide names', () => {
  const forms = [...new Set(found.map(({ file, text }) => `${file}: ${text}`))];
  expect(forms).toMatchInlineSnapshot(`
    [
      "docs/guide/adopting.md: { remove: todo }",
      "docs/guide/adopting.md: { refetch: ['Todo'] }",
      "docs/guide/adopting.md: refetch: false",
      "docs/guide/adopting.md: { optimistic: { ... } }",
      "docs/guide/adopting.md: insert: { into: feed, value }",
      "docs/guide/adopting.md: remove: issue",
      "docs/guide/costs.md: refetch: false",
      "docs/guide/costs.md: refetch: ['Type']",
      "docs/guide/costs.md: refetch: { Board: 'board' }",
      "docs/guide/definitions.md: insert: { into: shown }",
      "docs/guide/definitions.md: remove: { from: shown }",
      "docs/guide/errors.md: insert: { into, value }",
      "docs/guide/errors.md: { __typename: 'Todo', id, ...fields }",
      "docs/guide/errors.md: { __typename: 'Todo', id }",
      "docs/guide/errors.md: edge: { starredAt }",
      "docs/guide/errors.md: refetch: { Type: 'field' }",
      "docs/guide/errors.md: at: 'end'",
      "docs/guide/errors.md: at: 'start'",
      "docs/guide/errors.md: refetch: { Board: 'board' }",
      "docs/guide/errors.md: refetch: false",
      "docs/guide/errors.md: value: label",
      "docs/guide/errors.md: refetch: ['Comment']",
      "docs/guide/errors.md: remove: 'Comment'",
      "docs/guide/errors.md: remove: true",
      "docs/guide/errors.md: remove: { from }",
      "docs/guide/errors.md: refetch: ['Label']",
      "docs/guide/examples.md: insert: { into: feed }",
      "docs/guide/examples.md: remove: { from: feed }",
      "docs/guide/mutations.md: refetch: false",
      "docs/guide/mutations.md: { __typename: 'Query', openCount }",
      "docs/guide/mutations.md: remove: todo",
      "docs/guide/mutations.md: { __typename: 'Todo', id }",
      "docs/guide/mutations.md: remove: { from, value }",
      "docs/guide/mutations.md: insert: { into: feed }",
      "docs/guide/mutations.md: insert: { into, value, at }",
      "docs/guide/mutations.md: at: 'start'",
      "docs/guide/mutations.md: into: feed",
      "docs/guide/mutations.md: into: timeline",
      "docs/guide/mutations.md: into: data.messages",
      "docs/guide/mutations.md: into: current.data.value!",
      "docs/guide/mutations.md: into: labels",
      "docs/guide/mutations.md: value: label",
      "docs/guide/mutations.md: refetch: []",
      "docs/guide/mutations.md: refetch: ['User']",
      "docs/guide/mutations.md: at: 'end'",
      "docs/guide/mutations.md: insert: { into: repository.stargazers({ first: 5 }).edges, value: viewer, edge: { starredAt: new Date().toISOString() } }",
      "docs/guide/mutations.md: insert: { into, at }",
      "docs/guide/mutations.md: remove: 'Comment'",
      "docs/guide/mutations.md: refetch: ['Comment']",
      "docs/guide/mutations.md: refetch: ['Label']",
      "docs/guide/mutations.md: insert: { into: feed, at: 'end' }",
      "docs/guide/mutations.md: remove: true",
      "docs/guide/mutations.md: remove: comment",
      "docs/guide/mutations.md: remove: { from: feed }",
      "docs/guide/mutations.md: refetch: ['Todo']",
      "docs/guide/mutations.md: refetch: ['Type']",
      "docs/guide/pagination.md: insert: { into: feed }",
      "docs/guide/pagination.md: at: 'end'",
      "docs/guide/pagination.md: refetch: false",
      "docs/guide/pagination.md: at: 'start'",
      "docs/guide/pagination.md: refetch: { Board: 'board' }",
      "docs/guide/pagination.md: remove: { from: feed }",
      "docs/guide/queries.md: insert: { into: feed }",
      "docs/guide/queries.md: refetch: false",
      "docs/guide/queries.md: insert: { into }",
      "docs/guide/server.md: { refetch: ['Todo'] }",
      "docs/guide/testing.md: refetch: false",
    ]
  `);
});

it('shows each in a block that compiles, of its section or of one its sentence links to, or anywhere for a section that compiles none', () => {
  const missing: Record<string, string[]> = {};
  for (const { file, code, text, links } of found) {
    const form = parse(text);
    if (form && [code || everywhere, ...links].some((each) => shows(each, form))) continue;
    const list = (missing[file] ??= []);
    if (!list.includes(text)) list.push(text);
  }
  expect(missing).toEqual(NOT_SHOWN);
});

it('reads a form by its shape', () => {
  const code = "mutation.addTodo({ text }, { insert: { into: query.todos({ limit }), value: { id: temporaryId(), text }, at: 'end' }, refetch: false });";
  const holds = (text: string) => shows(code, parse(text)!);
  expect(holds('refetch: false')).toBe(true);
  expect(holds("refetch: ['Todo']")).toBe(false);
  expect(holds('insert: { into, value, at }')).toBe(true);
  expect(holds("insert: { into: feed, at: 'end' }")).toBe(true);
  expect(holds("at: 'start'")).toBe(false);
  expect(holds('insert: { into: query.todos({ limit }), value: { ... } }')).toBe(true);
  expect(holds('insert: { into: data.todos }')).toBe(false);
  expect(holds('{ id, ...fields }')).toBe(true);
  expect(holds('remove: todo')).toBe(false);
});
