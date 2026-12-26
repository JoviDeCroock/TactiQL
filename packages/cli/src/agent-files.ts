/**
 * What `tactiql init` leaves in an app for coding agents: a short section in the instructions they read
 * at the start of a session (AGENTS.md, CLAUDE.md), and with `--skills` the skills. An agent that has never
 * heard of tactiql learns from the section that this app has it, when to use it and how to check its work.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { END, findSection, hashOf, NPM_FORM, VERSION, withoutFences } from './guide.ts';

/** The app the files are for, its paths absolute. */
export interface AgentsApp {
  /** The project's own tactiql (`runner`). */
  form: string;
  /** The option that names the config, where it is not the default one: ` --config <file>`. */
  config: string;
  /** The command that type-checks the app. */
  typecheck: string;
  schema: readonly string[];
  /** The generated module. */
  generated: string;
  /** The boundary the screens render in, where the app has components. */
  root: string | undefined;
  /** A module that starts a query, to copy from. */
  example: string | undefined;
  next: boolean;
}

const slashes = (path: string) => path.split(sep).join('/');

/**
 * The section, at most 15 lines with its markers: every session pays for it, and `tactiql agents` prints the rest.
 * The blank lines inside the markers are Prettier's.
 */
function agentsSection(directory: string, app: AgentsApp): string {
  const shown = (path: string) => `\`${slashes(relative(directory, path))}\``;
  const { form, config } = app;
  const schema = app.schema.map(shown).join(', ');
  const generated = shown(app.generated);
  const text = `
## Server data in components: TactiQL

Read a field where you render it (\`{todo.status}\`): the compiler writes the GraphQL query. Paths and commands are for the directory of this package's \`package.json\`.

- **Use it when** a component shows or changes data of ${schema}: a new field on a screen, a list, a detail view, a mutation. Import \`startQuery\`, or \`startMutation\` to write, from ${generated}. Write no GraphQL string, no urql hook and no \`fetch\` for these.
- **Don't use it** for data that schema does not have (one call to another endpoint: plain \`fetch\` or RPC is less work), to implement an API endpoint, or for state only the browser has.
- **Copy** ${app.example ? `${shown(app.example)} or another module that calls \`startQuery()\`` : `a pattern that \`${form} agents\` prints`}. A child takes the object as a prop typed from ${generated} and reads its own fields: the parent's query gets them by itself, for every row of a list.${app.root ? ` Put screens under urql's \`<Provider>\`, inside \`<QueryRoot>\` (${shown(app.root)}).` : ''}
- **A part that loads on demand**, such as a detail view, takes the id, not the object: it calls \`startQuery()\` itself, under ${app.root ? 'a `<QueryRoot>`' : 'a boundary'} of its own. So the list does not fetch its fields and stays on screen while it loads.
- **Never edit** ${generated}: it is generated. ${schema} must match the API: add a field to it only once the server has that field, then run \`${form} codegen${config}\`.
- **Verify** every change with \`${app.typecheck}\` and \`${form} check --json${config}\`. Done is exit code 0 from both, and every diagnostic read: apply its \`fix\` unless that is \`suggested\`, or follow its \`help\`. A \`note\` may stay.
- **Before** a mutation, pagination, sign-in${app.next ? ', a server component' : ''} or a test, read its topic: \`${form} agents mutations\`, for example. \`${form} agents --topics\` lists them; \`${form} agents\` prints the long guide.

`;
  return `<!-- tactiql:start ${VERSION} ${hashOf(text)} -->\n${text}${END}\n`;
}

/** `changed`: the section there has changes of the user's; `encoding`: the file is not UTF-8; `open`: it ends in a code block, where a section is none. All are left as they are. */
type Written = 'created' | 'edited' | 'unchanged' | 'changed' | 'encoding' | 'open';

/** Puts the section into a file of instructions: in place of the one an `init` wrote there, else at its end. Nothing else in it changes. */
function writeSection(file: string, section: string, dryRun: boolean): Written {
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
  // UTF-16 of plain English is valid UTF-8 with a NUL after each letter.
  if (current.includes('\0')) return 'encoding';
  const there = findSection(current);
  if (there?.changed) return 'changed';
  if (there?.version === VERSION && hashOf(there.body) === hashOf(findSection(section)!.body)) return 'unchanged';
  // The file's own line ends: one that git checked out with CRLF is not mixed.
  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  const text = section.replaceAll('\n', eol);
  const next = there
    ? current.slice(0, there.index) + text.trimEnd() + current.slice(there.index + there.length)
    : `${current}${!current || current.endsWith(eol + eol) ? '' : current.endsWith(eol) ? eol : eol + eol}${text}`;
  if (!findSection(next)) return 'open';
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

/** Whether a path leads out of `directory`: a link to another package's file, where this app's paths and commands are wrong. */
const leadsOut = (directory: string, path: string) => !realPath(path).startsWith(realPath(directory) + sep);

/** The text of a file, or undefined where there is none or it cannot be read. */
function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

/** Whether a path leads to a file: not a directory, nor a link to nowhere. */
export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** What Claude Code reads instead of AGENTS.md: where one of them is, it reads an AGENTS.md only through an import. The last is one person's own. */
const CLAUDE_FILES = ['CLAUDE.md', join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md'];
/** Every project's of this user: read next to a project's instructions, not in place of them. */
const USER_FILE = join(homedir(), '.claude', 'CLAUDE.md');

/** Whether a file is `agentsFile` under another name (a link), or imports it: `@AGENTS.md`, from the file's own directory. */
function readsAgentsFile(file: string, agentsFile: string): boolean {
  const target = realPath(agentsFile);
  if (realPath(file) === target) return true;
  // An import named in code is not one.
  const text = withoutFences(readText(file) ?? '').replace(/`[^`\n]*`/g, '');
  return [...text.matchAll(/(?:^|\s)@(\S+)/g)].some((match) => realPath(resolve(dirname(file), match[1]!.replace(/[.,;:!?)]+$/, ''))) === target);
}

/** The files that keep Claude Code from reading `directory`'s AGENTS.md, all in one directory: its own, or the nearest above it in the repository. */
function hidingClaudeFiles(directory: string): string[] {
  const agentsFile = join(directory, 'AGENTS.md');
  for (let dir = directory; ; dir = dirname(dir)) {
    const files = CLAUDE_FILES.map((name) => join(dir, name)).filter((file) => file !== USER_FILE && isFile(file));
    if (files.some((file) => readsAgentsFile(file, agentsFile))) return [];
    if (files.length || existsSync(join(dir, '.git')) || dirname(dir) === dir) return files;
  }
}

/** The module the section there says to copy: kept while it can be, so that a new module does not change a committed line. */
export function copiedModule(directory: string): string | undefined {
  const section = findSection(readText(join(directory, 'AGENTS.md')) ?? '');
  const path = /\*\*Copy\*\* `([^`]+)` or another/.exec(section?.body ?? '')?.[1];
  return path && join(directory, path);
}

/** Where agents look for a project's skills: Claude Code in the first, others in the second. */
const SKILL_DIRS = [join('.claude', 'skills'), join('.agents', 'skills')];

/** The skills shipped with the CLI; in tactiql's own repository, the ones at its root. */
function skillsSource(): URL {
  const packed = new URL('../skills/', import.meta.url);
  return existsSync(packed) ? packed : new URL('../../../skills/', import.meta.url);
}

/** The line that ends a skill's front matter: who wrote it, by the version and a hash of the rest of the file. */
const STAMP = /(?<=^---\n(?:(?!---\n).*\n)*)metadata: \{ tactiql: ["'](\S+) ([0-9a-f]{16})["'] \}\n(?=---\n)/;

/** Each skill for the app as `init` writes it: its commands in the project's form, and stamped. Not the setup skill: `init` is the setup. */
function skills(app: AgentsApp): { name: string; text: string }[] {
  const source = skillsSource();
  const names = readdirSync(source).filter((name) => name.startsWith('tactiql-') && name !== 'tactiql-setup' && (app.next || name !== 'tactiql-server'));
  return names.sort().map((name) => {
    const text = readFileSync(new URL(`${name}/SKILL.md`, source), 'utf8').replaceAll('\r\n', '\n').replaceAll(NPM_FORM, app.form);
    const end = text.indexOf('\n---\n', 3) + 1;
    return { name, text: `${text.slice(0, end)}metadata: { tactiql: "${VERSION} ${hashOf(text)}" }\n${text.slice(end)}` };
  });
}

/** Writes the skills into the directory's `SKILL_DIRS`, replacing only files an earlier `init` wrote; without `add`, only where there is one. */
function writeSkills(directory: string, app: AgentsApp, add: boolean, dryRun: boolean): Record<'created' | 'edited' | 'kept' | 'failed', string[]> {
  const result = { created: [] as string[], edited: [] as string[], kept: [] as string[], failed: [] as string[] };
  // One directory may be a link to the other, or a skill in one to that in the other: each file once.
  const seen = new Set<string>();
  for (const { name, text } of skills(app)) {
    for (const dir of SKILL_DIRS) {
      const path = join(dir, name, 'SKILL.md');
      const shown = slashes(path);
      try {
        const file = realPath(join(directory, path));
        const there = existsSync(file);
        if (seen.has(file) || (!there && !add)) continue;
        seen.add(file);
        if (leadsOut(directory, file)) {
          result.failed.push(`${shown} (a link out of this directory)`);
          continue;
        }
        const current = there ? readFileSync(file, 'utf8').replaceAll('\r\n', '\n') : undefined;
        const stamp = current && STAMP.exec(current);
        // One the user changed, or installed another way, is theirs.
        if (there && (!stamp || hashOf(current!.replace(STAMP, '')) !== stamp[2])) {
          if (add || stamp) result.kept.push(shown);
          continue;
        }
        // The same skill as another version's: nothing to change in the app's repository.
        if (stamp && stamp[2] === STAMP.exec(text)![2]) continue;
        if (!dryRun) {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, text);
        }
        result[there ? 'edited' : 'created'].push(shown);
      } catch (error) {
        result.failed.push(`${shown} (${codeOf(error)})`);
      }
    }
  }
  return result;
}

/** The system's code for a file that could not be read or written; any other error is a bug, and thrown. */
function codeOf(error: unknown): string {
  const { code } = error as { code?: string };
  if (!code) throw error;
  return code;
}

/** Writes the section, and with `addSkills` the skills, into `directory`: the files it made and changed, and what the user should know of it. */
export function writeAgentFiles(directory: string, app: AgentsApp, addSkills: boolean, dryRun: boolean): { created: string[]; edited: string[]; decisions: string[] } {
  const created: string[] = [];
  const edited: string[] = [];
  const decisions: string[] = [];
  const shown = (path: string) => slashes(relative(directory, path));
  const section = agentsSection(directory, app);
  const agentsFile = join(directory, 'AGENTS.md');
  const hiding = hidingClaudeFiles(directory);
  const claude = CLAUDE_FILES.slice(0, 2).map((name) => join(directory, name));
  // The section goes into AGENTS.md, a CLAUDE.md of the directory that hides it, and one that has a section from when it did.
  const own = claude.find((file) => hiding.includes(file));
  const files = [agentsFile, ...claude.filter((file) => file === own || findSection(readText(file) ?? ''))];

  const holding: string[] = [];
  for (const path of files.filter((file, index) => files.findIndex((other) => realPath(other) === realPath(file)) === index)) {
    const file = shown(path);
    if (leadsOut(directory, path)) {
      decisions.push(`Agents: ${file} is a link to ${shown(realPath(path))}, outside this directory; left as it is.`);
      continue;
    }
    try {
      const written = writeSection(path, section, dryRun);
      if (written === 'created') created.push(file);
      else if (written === 'edited') edited.push(file);
      if (written === 'encoding') decisions.push(`Agents: ${file} is not UTF-8; left as it is. Save it as UTF-8 and run init again to add the section.`);
      if (written === 'open') decisions.push(`Agents: ${file} ends in a code block that is not closed; left as it is. Close it and run init again to add the section.`);
      if (written === 'created' || written === 'edited') holding.push(file);
      if (written === 'changed') {
        decisions.push(`Agents: left the tactiql section of ${file} as it is: changed since init wrote it. Move your lines out of it, delete the rest of it and run init again for this version's.`);
      }
    } catch (error) {
      decisions.push(`Agents: could not write ${file} (${codeOf(error)}); the rest is done.`);
    }
  }
  if (holding.length) {
    decisions.push(`Agents: a section in ${holding.join(' and ')} tells coding agents when to use TactiQL and how to check it. Commit it. To go without, delete it, and run init with --no-agents from then on.`);
  }
  if (hiding.length && !own) {
    const reads = `Claude Code reads ${shown(hiding[0]!)} and not the AGENTS.md here`;
    const path = join(directory, 'CLAUDE.md');
    // The team's, in a directory above: one line here makes it read both. One person's own file says nothing of the team's.
    if (hiding.every((file) => basename(file) !== 'CLAUDE.local.md') && !lstatSync(path, { throwIfNoEntry: false })) {
      if (!dryRun) writeFileSync(path, '@AGENTS.md\n');
      created.push('CLAUDE.md');
      decisions.push(`Agents: ${reads}: ${dryRun ? 'would write' : 'wrote'} a CLAUDE.md that imports it.`);
    } else decisions.push(`Agents: ${reads}. Make a CLAUDE.md here with the line @AGENTS.md, and it reads both. Not written.`);
  }

  const written = writeSkills(directory, app, addSkills, dryRun);
  created.push(...written.created);
  edited.push(...written.edited);
  if (written.kept.length) {
    decisions.push(`Agents: left ${written.kept.join(', ')} as ${written.kept.length > 1 ? 'they are' : 'it is'}: changed since init wrote it, or installed another way. Delete a file and run init --skills for this version's.`);
  }
  if (written.failed.length) decisions.push(`Agents: could not write ${written.failed.join(', ')}; the rest is done.`);
  return { created, edited, decisions };
}
