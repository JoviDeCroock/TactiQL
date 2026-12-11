/**
 * The README, CONTRIBUTING.md, AGENTS.md and the guide (docs/guide) link to files that exist,
 * and to headings that exist: a section moved from one file of the guide to another, or
 * renamed, shows here as the links that still point at its old place.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const guide = join(repo, 'docs', 'guide');
const documents = [
  join(repo, 'README.md'),
  join(repo, 'CONTRIBUTING.md'),
  join(repo, 'AGENTS.md'),
  ...readdirSync(guide).filter((name) => name.endsWith('.md')).map((name) => join(guide, name)),
];

/** The markdown outside fenced code blocks. */
function unfenced(markdown: string): string {
  return markdown.split(/^```.*$/m).filter((_, index) => index % 2 === 0).join('\n');
}

/** The markdown outside code: fenced blocks and inline code spans. */
function prose(markdown: string): string {
  return unfenced(markdown).replace(/`[^`\n]*`/g, '``');
}

/** GitHub's anchors for the headings of a markdown document. */
function anchors(markdown: string): Set<string> {
  const seen = new Map<string, number>();
  const out = new Set<string>();
  for (const [, text] of unfenced(markdown).matchAll(/^#{1,6} (.+)$/gm)) {
    const base = text!.replace(/`/g, '').replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').toLowerCase().replace(/ /g, '-');
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    out.add(count ? `${base}-${count}` : base);
  }
  return out;
}

it.each(documents.map((file) => [relative(repo, file), file]))('%s links to files and headings that exist', (_, file) => {
  const text = readFileSync(file, 'utf8');
  const links = [...prose(text).matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]!).filter((url) => !/^[a-z]+:/i.test(url));
  for (const link of links) {
    const [path, anchor] = link.split('#') as [string, string | undefined];
    const target = path ? join(dirname(file), path) : file;
    expect(existsSync(target), `${link}: ${relative(repo, target)} does not exist`).toBe(true);
    if (anchor === undefined || /^L\d+(-L\d+)?$/.test(anchor) || !target.endsWith('.md') || statSync(target).isDirectory()) continue;
    expect(anchors(readFileSync(target, 'utf8')).has(anchor), `${link}: no heading #${anchor} in ${relative(repo, target)}`).toBe(true);
  }
});
