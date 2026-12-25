/**
 * What `tactiql init` leaves in an app for coding agents: a short section in the instructions they read
 * at the start of a session (AGENTS.md, CLAUDE.md), and the skills. An agent that has never heard of
 * tactiql learns from them that this app has it, when to use it and how to check its work.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { TOPIC_NAMES } from '@tactiql/compiler';
import { END, NPM_FORM, SECTION, VERSION } from './guide.ts';

/** What the section says of the app it is in: paths relative to the file it is in. */
interface AgentsSection {
  /** The project's own tactiql (`runner`). */
  form: string;
  /** The schema files, as the config names them. */
  schema: string;
  /** The generated module. */
  generated: string;
  /** A module that starts a query, to copy from. */
  example: string | undefined;
}

/**
 * A hash of a text whatever its line ends and wrapping, which a formatter changes: with it, what `init` wrote says
 * whether someone has changed it since. Then it is theirs, and `init` leaves it alone.
 */
const hashOf = (text: string) => createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);

/**
 * The section, at most 15 lines with its markers: every session pays for it, and `tactiql agents` prints the rest.
 * The blank lines inside the markers are Prettier's.
 */
function agentsSection({ form, schema, generated, example }: AgentsSection): string {
  const text = `
## Server data in components: TactiQL

Read a field where you render it (\`{todo.status}\`): the compiler writes the GraphQL query. Run commands in this directory, as written.

- **Use it when** a component shows or changes data of \`${schema}\`: a new field on a screen, a list, a detail view, two types on one screen, a mutation. Write no \`fetch\` and no GraphQL string for these.
- **Don't use it** for data that schema does not have (one call to another endpoint: plain \`fetch\` or RPC is less work), to implement an API endpoint, or for state only the browser has.
- **Copy** ${example ? `\`${example}\` or another module that calls \`startQuery()\`` : `a pattern that \`${form} agents\` prints`}. A child takes the object as a prop typed from \`${generated}\` and reads its own fields; no parent changes.
- **Never edit** \`${generated}\`: it is generated. \`${schema}\` must match the API: add a field to it only once the server has that field, then run \`${form} codegen\`.
- **Verify** every change with the app's type check (\`tsc\`) and \`${form} check --json\`. Done is no type error, exit code 0, and every diagnostic read: a request per row is only a note. Apply each \`fix\`, or follow \`help\`.
- **Before** a mutation, pagination, sign-in, a server component or a test, read \`${form} agents <topic>\`: ${TOPIC_NAMES.join(', ')}. \`${form} agents\` prints the whole guide.

`;
  return `<!-- tactiql:start ${VERSION} ${hashOf(text)} -->\n${text}${END}\n`;
}

/** `changed`: the section there has changes of the user's; `encoding`: the file is not UTF-8. Both are left as they are. */
type Written = 'created' | 'edited' | 'unchanged' | 'changed' | 'encoding';

/** Puts the section into a file of instructions: in place of the one an `init` wrote there, else at its end. Nothing else in it changes. */
function writeSection(file: string, section: string, dryRun = false): Written {
  if (!existsSync(file)) {
    if (!dryRun) writeFileSync(realPath(file), section);
    return 'created';
  }
  let current: string;
  try {
    current = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
  } catch (error) {
    if ((error as { code?: string }).code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
    return 'encoding';
  }
  const match = SECTION.exec(current);
  // A section without a hash is an earlier version's, which init has always replaced.
  if (match?.[2]) {
    if (hashOf(match[3]!) !== match[2]) return 'changed';
    const [, version, hash] = SECTION.exec(section)!;
    if (match[1] === version && match[2] === hash) return 'unchanged';
  }
  // The file's own line ends: one that git checked out with CRLF is not mixed.
  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  const text = section.replaceAll('\n', eol);
  const next = match
    ? current.slice(0, match.index) + text.trimEnd() + current.slice(match.index + match[0].length)
    : `${current}${!current || current.endsWith(eol + eol) ? '' : current.endsWith(eol) ? eol : eol + eol}${text}`;
  if (!dryRun) writeFileSync(file, next);
  return 'edited';
}

/** Where a path leads through its links, also when the end of it is not there yet. */
function realPath(path: string, links = 0): string {
  const parent = dirname(path);
  if (parent === path) return path;
  const at = join(realPath(parent, links), basename(path));
  // As many links as the system follows: more is a loop.
  return links < 40 && lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink() ? realPath(resolve(dirname(at), readlinkSync(at)), links + 1) : at;
}

const isFile = (path: string) => !!statSync(path, { throwIfNoEntry: false })?.isFile();

/** What Claude Code reads instead of AGENTS.md: where one of them is, it reads an AGENTS.md only through an import. The last is one person's own. */
const CLAUDE_FILES = ['CLAUDE.md', join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md'];

/** Whether a file is `agentsFile` under another name (a link), or imports it: `@AGENTS.md`, from the file's own directory. */
function readsAgentsFile(file: string, agentsFile: string): boolean {
  if (realPath(file) === realPath(agentsFile)) return true;
  // An import named in code is not one.
  const text = readFileSync(file, 'utf8').replace(/^```[^]*?^```|`[^`\n]*`/gm, '');
  return [...text.matchAll(/(?:^|\s)@(\S*AGENTS\.md)\b/g)].some((match) => resolve(dirname(file), match[1]!) === agentsFile);
}

/**
 * The file that keeps Claude Code from reading `directory`'s AGENTS.md: the directory's own, or one above it
 * up to the repository's root. Undefined when there is none, or when the directory's own reads AGENTS.md.
 * `shared`: it is the directory's and the whole team's, so the section can go into it too.
 */
function hidingClaudeFile(directory: string): { file: string; shared: boolean } | undefined {
  const agentsFile = join(directory, 'AGENTS.md');
  for (let dir = directory; ; dir = dirname(dir)) {
    const files = CLAUDE_FILES.map((name) => join(dir, name)).filter(isFile);
    if (files.some((file) => readsAgentsFile(file, agentsFile))) return undefined;
    if (files.length) return { file: files[0]!, shared: dir === directory && basename(files[0]!) === 'CLAUDE.md' };
    if (existsSync(join(dir, '.git')) || dirname(dir) === dir) return undefined;
  }
}

/** The files of `directory` that get the section: AGENTS.md, a CLAUDE.md that hides it, and one that has a section from when it did. */
function sectionFiles(directory: string): string[] {
  const hiding = hidingClaudeFile(directory);
  const claude = CLAUDE_FILES.slice(0, 2).map((name) => join(directory, name)).filter((file) =>
    isFile(file) && ((hiding?.shared && hiding.file === file) || SECTION.test(readFileSync(file, 'utf8'))));
  const files = [join(directory, 'AGENTS.md'), ...claude];
  return files.filter((file, index) => files.findIndex((other) => realPath(other) === realPath(file)) === index);
}

/** Where agents look for a project's skills: Claude Code in the first, others in the second. */
const SKILL_DIRS = [join('.claude', 'skills'), join('.agents', 'skills')];

/** The skills shipped with the CLI; in tactiql's own repository, the ones at its root. */
function skillsSource(): URL {
  const packed = new URL('../skills/', import.meta.url);
  return existsSync(packed) ? packed : new URL('../../../skills/', import.meta.url);
}

/** The line of a skill's front matter that says who wrote it: the version, and a hash of the rest of the file. */
const STAMP = /^metadata: \{ tactiql: ["'](\S+) ([0-9a-f]{16})["'] \}\r?\n/m;

/** Each skill as `init` writes it: its commands in the project's form, and stamped. Not the setup skill: `init` is the setup. */
function skills(form: string): { name: string; text: string }[] {
  const source = skillsSource();
  return readdirSync(source).filter((name) => name.startsWith('tactiql-') && name !== 'tactiql-setup').sort().map((name) => {
    const text = readFileSync(new URL(`${name}/SKILL.md`, source), 'utf8').replaceAll('\r\n', '\n').replaceAll(NPM_FORM, form);
    const end = text.indexOf('\n---\n', 3) + 1;
    return { name, text: `${text.slice(0, end)}metadata: { tactiql: "${VERSION} ${hashOf(text)}" }\n${text.slice(end)}` };
  });
}

/** Writes the skills into the directory's `SKILL_DIRS`, replacing only files an earlier `init` wrote. Paths are relative to it. */
function writeSkills(directory: string, form: string, dryRun = false): { created: string[]; edited: string[]; kept: string[]; failed: string[] } {
  const result = { created: [] as string[], edited: [] as string[], kept: [] as string[], failed: [] as string[] };
  // One directory may be a link to the other, or a skill in one to that in the other: each file once.
  const seen = new Set<string>();
  for (const { name, text } of skills(form)) {
    for (const dir of SKILL_DIRS) {
      const path = join(dir, name, 'SKILL.md');
      try {
        const file = realPath(join(directory, path));
        if (seen.has(file)) continue;
        seen.add(file);
        const current = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
        const stamp = current === undefined ? undefined : STAMP.exec(current);
        // One the user changed, or installed another way, is theirs.
        if (current !== undefined && (!stamp || hashOf(current.replace(STAMP, '')) !== stamp[2])) {
          result.kept.push(path);
          continue;
        }
        const [, version, hash] = STAMP.exec(text)!;
        if (stamp?.[1] === version && stamp?.[2] === hash) continue;
        if (!dryRun) {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, text);
        }
        result[current === undefined ? 'created' : 'edited'].push(path);
      } catch (error) {
        if (!(error as { code?: string }).code) throw error;
        result.failed.push(`${path} (${(error as { code: string }).code})`);
      }
    }
  }
  return result;
}

/** The app the files are for: `AgentsSection` with absolute paths. */
export interface AgentsApp {
  form: string;
  schema: readonly string[];
  generated: string;
  example: string | undefined;
}

/** Writes the section and the skills into `directory`: the files it made and changed, and what the user should know of it. */
export function writeAgentFiles(directory: string, app: AgentsApp, dryRun: boolean): { created: string[]; edited: string[]; decisions: string[] } {
  const slashes = (path: string) => path.split(sep).join('/');
  const shown = (path: string) => slashes(relative(directory, path));
  const created: string[] = [];
  const edited: string[] = [];
  const decisions: string[] = [];
  const section = agentsSection({
    form: app.form,
    schema: app.schema.map(shown).join('`, `'),
    generated: shown(app.generated),
    example: app.example && shown(app.example),
  });
  const holding: string[] = [];
  for (const path of sectionFiles(directory)) {
    const file = shown(path);
    try {
      const written = writeSection(path, section, dryRun);
      if (written === 'created') created.push(file);
      else if (written === 'edited') edited.push(file);
      if (written === 'encoding') decisions.push(`Agents: ${file} is not UTF-8; left as it is. Save it as UTF-8 and run init again to add the section.`);
      else holding.push(file);
      if (written === 'changed') {
        decisions.push(`Agents: left the tactiql section of ${file} as it is: changed since init wrote it. Move your lines out of it, delete the rest of it and run init again for this version's.`);
      }
    } catch (error) {
      if (!(error as { code?: string }).code) throw error;
      decisions.push(`Agents: could not write ${file} (${(error as { code: string }).code}); the rest is done.`);
    }
  }
  const skills = writeSkills(directory, app.form, dryRun);
  created.push(...skills.created.map(slashes));
  edited.push(...skills.edited.map(slashes));
  decisions.push(
    `Agents: ${holding.length ? `a section in ${holding.join(' and ')} says when to use TactiQL and how to check it; ` : ''}skills in ${SKILL_DIRS.map(slashes).join(' and ')}. ` +
      'Commit them, or run init with --no-agents to write neither.',
  );
  const hiding = hidingClaudeFile(directory);
  if (hiding && !hiding.shared) {
    decisions.push(`Agents: Claude Code reads ${shown(hiding.file)} and not the AGENTS.md here. Make a CLAUDE.md here with the line @AGENTS.md, and it reads both. Not written.`);
  }
  if (skills.kept.length) {
    decisions.push(`Agents: left ${skills.kept.map(slashes).join(', ')} as ${skills.kept.length > 1 ? 'they are' : 'it is'}: changed since init wrote it, or installed another way. Delete a file and run init again for this version's.`);
  }
  if (skills.failed.length) decisions.push(`Agents: could not write ${skills.failed.map(slashes).join(', ')}; the rest is done.`);
  return { created, edited, decisions };
}
