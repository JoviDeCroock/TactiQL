/** The guide for agents: `tactiql agents` and its topics, `check --fix`, what `init` leaves for agents, and the topics `check` names. */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { registry, TOPIC_NAMES, type Topic } from '@tactiql/compiler';
import { describe, expect, it } from 'vitest';
import { answer, fixture, here, runHere, scratch, tactiql, tactiqlIn } from './cli-run.ts';

describe('tactiql agents', () => {
  it('prints the guide with a row for every documented code, and stays short', async () => {
    const { stdout, status } = await tactiql('agents');
    expect(status).toBe(0);
    expect(stdout).toMatch(/^# tactiql: guide for coding agents/);
    const explained = JSON.parse((await tactiql('explain', '--json')).stdout).codes;
    for (const { code, title } of explained) expect(stdout).toContain(`| ${code} | ${title} | `);
    expect(stdout).not.toContain('<!-- tactiql:recipes -->');
    // Patterns 5 to 8 (refetch and pagination), optimistic values in pattern 4 and their
    // codes made it longer, then pattern 8 as one complete feature (a hook's feed with a
    // filter, rows that run a mutation) with the Pages contract. Then queries outside
    // components: one hover-to-render example and its mistakes, and rows TACTIQL1090-1099.
    // Then signed-in apps (the visitor's api and the HTML pass, service apis, shared: true),
    // and sign-in with a signal of clients (connect(session), TACTIQL1245). Then the index of
    // topics at the top (10 lines: its heading and one line per topic, client-state the
    // seventh); the topics themselves
    // are printed on their own (`tactiql agents <topic>`), each with its own budget below.
    // Keep the hand-written part near this size; the table below it has one row per code,
    // and grows with the codes.
    const rows = stdout.split('\n').filter((line) => /^\| TACTIQL\d{4} \| /.test(line));
    expect(rows).toHaveLength(explained.length);
    // Then the costs topic's line in the index, the workflow's step after a change (tactiql diff) and diff's JSON: 3 lines.
    // (397, then 400: three lines for what a library reads by name, TACTIQL1013 and TACTIQL1352. Then 399: each command
    // a line, its --json fields and why's kinds in `tactiql agents commands`, whose line the index gains.)
    expect(stdout.split('\n').length - rows.length).toBeLessThanOrEqual(400);
    // The index: a line per topic, the task and what goes wrong, and the command.
    for (const topic of TOPIC_NAMES) expect(stdout).toContain(`→ \`pnpm exec tactiql agents ${topic}\`\n`);
  });

  /** Lines each topic may have: what it must say, and no more. */
  const TOPIC_BUDGETS: Record<Topic, number> = {
    'server-components': 130,
    auth: 130,
    pagination: 120,
    // +2: what no refetch, refetch: [] and refetch: false ask after an insert, a line each.
    // +4: a subscription's insert and remove.
    mutations: 121,
    'client-state': 120,
    testing: 185,
    // <Later> and its document first; then, for a server without @defer, the header that runs a definition the
    // details panel shares: its file, and the fixture of what that panel reads.
    'later-parts': 160,
    // startQuery(todo) and its document, a part behind a guard in a list, what a row costs, an optimistic object.
    again: 105,
    // tactiql diff's output for a list field and for a mutation's response, the fix of the first, the snapshot file.
    costs: 90,
    // Each command's --json fields; a component, what why says of its line, and what each kind means; a diagnostic's shape.
    commands: 60,
  };

  it('--topics lists the topics; a topic, or another name of it, prints it; each fits its budget', async () => {
    const list = await tactiql('agents', '--topics');
    expect(list.status).toBe(0);
    const lines = list.stdout.trimEnd().split('\n');
    expect(lines).toHaveLength(TOPIC_NAMES.length);
    lines.forEach((line, index) =>
      expect(line).toMatch(new RegExp(`^- .+: .+ → \`pnpm exec tactiql agents ${TOPIC_NAMES[index]}\`$`)),
    );
    for (const topic of TOPIC_NAMES) {
      const { status, stdout } = await tactiql('agents', topic);
      expect(status).toBe(0);
      expect(stdout).toMatch(new RegExp(`^# pnpm exec tactiql agents ${topic}: `));
      expect(stdout.split('\n').length, topic).toBeLessThanOrEqual(TOPIC_BUDGETS[topic]);
    }
    // A task's name or a feature's finds the topic.
    expect((await tactiql('agents', 'sign-in')).stdout).toBe((await tactiql('agents', 'auth')).stdout);
    expect((await tactiql('agents', 'load-more')).stdout).toBe((await tactiql('agents', 'pagination')).stdout);
    expect((await tactiql('agents', 'defer')).stdout).toMatch(/^# pnpm exec tactiql agents later-parts: /);
    expect((await tactiql('agents', 'Server Components')).stdout).toMatch(
      /^# pnpm exec tactiql agents server-components: /,
    );
  });

  it('an unknown topic prints the list and exits 2, a usage problem', async () => {
    const { status, stdout, stderr } = await tactiql('agents', 'graphql-strings');
    expect(status).toBe(2);
    expect(stderr).toBe('No topic "graphql-strings". The topics:\n');
    expect(stdout).toBe((await tactiql('agents', '--topics')).stdout);
    // A misspelt topic: the nearest named before the list.
    const misspelt = await tactiql('agents', 'paginaton');
    expect([misspelt.status, misspelt.stderr]).toEqual([
      2,
      'No topic "paginaton". Did you mean "pagination"? The topics:\n',
    ]);
  });

  it('--all prints the guide and every topic, each once', async () => {
    const { status, stdout } = await tactiql('agents', '--all');
    expect(status).toBe(0);
    expect(stdout.startsWith((await tactiql('agents')).stdout.trimEnd())).toBe(true);
    expect(stdout.match(/^# tactiql: guide for coding agents$/gm)).toHaveLength(1);
    for (const topic of TOPIC_NAMES)
      expect(stdout.match(new RegExp(`^# pnpm exec tactiql agents ${topic}: `, 'gm')), topic).toHaveLength(1);
  });

  it('every topic a recipe or a code names has a file', () => {
    for (const [code, info] of Object.entries(registry)) {
      for (const topic of [info.topic, ...info.recipes.map((recipe) => recipe.topic)]) {
        if (topic) expect(TOPIC_NAMES, `${code}: ${topic}`).toContain(topic);
      }
    }
    for (const topic of TOPIC_NAMES) expect(existsSync(join(here, '..', 'topics', `${topic}.md`)), topic).toBe(true);
  });

  it('check --fix applies every fix, in rounds, says what it changed and exits as the check after it', async () => {
    // Three problems with a fix: a method taken off the api (TACTIQL1120), api.live() without signals
    // (TACTIQL1147, a fix of the config file), a client made at the top of a server module (TACTIQL1186,
    // whose fix calls it in every module). The client in held.ts only has a fix once fetch is called on it.
    const dir = mkdtempSync(join(scratch, 'fix-'));
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    const read = (file: string) => readFileSync(join(dir, file), 'utf8');
    cpSync(join(fixture, '..', 'rsc', 'schema.graphql'), join(dir, 'schema.graphql'));
    write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: 'esnext',
          moduleResolution: 'bundler',
          jsx: 'preserve',
          noEmit: true,
          types: [],
        },
        include: ['src'],
      }),
    );
    write('src/runtime.d.ts', readFileSync(join(fixture, 'src', 'runtime.d.ts'), 'utf8'));
    write(
      'tactiql.config.json',
      '{\n  "schema": "schema.graphql",\n  "keyFields": false,\n  "serverComponents": true\n}\n',
    );
    write(
      'src/queries.ts',
      "import { defineQuery } from './graphql';\n\nexport const todoById = defineQuery((query, id: string) => query.todo({ id }));\n",
    );
    write(
      'src/held.ts',
      "import { connect } from './graphql';\nimport { todoById } from './queries';\n\nconst api = connect({ url: 'http://localhost/graphql' });\n" +
        'const { fetch } = api;\n\nexport async function load(id: string) {\n  return (await fetch(todoById, id))?.text;\n}\n',
    );
    write(
      'src/live.ts',
      "import { connect } from './graphql';\nimport { todoById } from './queries';\n\n" +
        "export const current = connect({ url: 'http://localhost/graphql' }).live(todoById, '1');\n\nexport function Done() {\n  return current.data.value?.done;\n}\n",
    );
    write(
      'src/app/home/page.tsx',
      "import { connect } from '../../graphql';\nimport { todoById } from '../../queries';\n\nexport const api = connect({ url: 'http://localhost/graphql' });\n\n" +
        "export default async function Page() {\n  return <p>{(await api.fetch(todoById, '1'))?.tags.join(', ')}</p>;\n}\n",
    );
    const cli = (...args: string[]) => tactiqlIn(dir, ...args, '--config', join(dir, 'tactiql.config.json'));
    expect((await cli('codegen')).status).toBe(0);
    expect((await cli('check')).status).toBe(1);
    const fixed = await cli('check', '--fix');
    expect(fixed.status).toBe(0);
    expect(fixed.stderr.split('\n').filter((line) => /^(Fixed|Applied)/.test(line))).toEqual([
      "Fixed TACTIQL1186 at src/app/home/page.tsx:4:20: Make a client per request with React's cache() (changed src/app/home/page.tsx)",
      'Fixed TACTIQL1120 at src/held.ts:5:9: Call fetch() on api (changed src/held.ts)',
      'Fixed TACTIQL1147 at src/live.ts:4:24: Set signals: true in tactiql.config.json (changed tactiql.config.json)',
      "Fixed TACTIQL1186 at src/held.ts:4:13: Make a client per request with React's cache() (changed src/held.ts)",
      'Applied 4 fix(es)',
    ]);
    expect(read('src/held.ts')).toBe(
      "import { cache } from 'react';\nimport { connect } from './graphql';\nimport { todoById } from './queries';\n\n" +
        "const api = cache(() => connect({ url: 'http://localhost/graphql' }));\n\nexport async function load(id: string) {\n  return (await api().fetch(todoById, id))?.text;\n}\n",
    );
    expect(read('src/app/home/page.tsx')).toContain(
      "export const api = cache(() => connect({ url: 'http://localhost/graphql' }));",
    );
    expect(read('src/app/home/page.tsx')).toContain("(await api().fetch(todoById, '1'))?.tags");
    expect(JSON.parse(read('tactiql.config.json'))).toEqual({
      signals: true,
      schema: 'schema.graphql',
      keyFields: false,
      serverComponents: true,
    });
    // The schema module was generated again for signals: true.
    expect(read('src/graphql.ts')).toContain('@tactiql/runtime/signals');
    // What is left has no fix: the live query's client (a call on connect(), not a const of it).
    const after = await cli('check', '--json');
    expect(after.status).toBe(0);
    const left = after.json.diagnostics.map(
      (diagnostic: { code: string; file: string; fix?: unknown }) =>
        `${diagnostic.code} ${diagnostic.file} ${diagnostic.fix ? 'fix' : '-'}`,
    );
    expect(left).toEqual(['TACTIQL1186 src/live.ts -']);
    // Nothing more to do: --json says what was fixed (nothing).
    expect((await cli('check', '--fix', '--json')).json).toMatchObject({ ok: true, fixed: [] });
  });

  it('check --fix leaves a suggested fix (TACTIQL1019) unapplied, says what it would write, and exits as the check after it', async () => {
    const dir = mkdtempSync(join(scratch, 'suggested-'));
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    cpSync(join(fixture, '..', 'rsc', 'schema.graphql'), join(dir, 'schema.graphql'));
    write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', noEmit: true, types: [] },
        include: ['src'],
      }),
    );
    write('src/runtime.d.ts', readFileSync(join(fixture, 'src', 'runtime.d.ts'), 'utf8'));
    write('tactiql.config.json', '{\n  "schema": "schema.graphql",\n  "keyFields": false\n}\n');
    const list =
      "import { startQuery } from './graphql';\n\ntype Iteratee<T> = ((row: T) => unknown) | string;\n" +
      'declare function sortBy<T>(rows: readonly T[], iteratee: Iteratee<T>): T[];\n\n' +
      "export function sorted() {\n  return sortBy(startQuery().todos({ limit: 10 }), 'txet').length;\n}\n";
    write('src/list.ts', list);
    const cli = (...args: string[]) => tactiqlIn(dir, ...args, '--config', join(dir, 'tactiql.config.json'));
    expect((await cli('codegen')).status).toBe(0);
    const fixed = await cli('check', '--fix');
    expect(fixed.status).toBe(1);
    expect(fixed.stderr.split('\n').filter((line) => /^(Fixed|Left|Applied|Nothing)/.test(line))).toEqual([
      "Left TACTIQL1019 at src/list.ts:7:52: Write 'text' (a suggestion: --fix does not apply it)",
      'Nothing to fix',
    ]);
    expect(readFileSync(join(dir, 'src', 'list.ts'), 'utf8')).toBe(list);
    // --json: the fix is listed with its edits, and kept in the diagnostic, flagged, for whoever chooses it.
    const json = (await cli('check', '--fix', '--json')).json;
    expect(json).toMatchObject({
      ok: false,
      fixed: [],
      suggested: [
        {
          code: 'TACTIQL1019',
          file: 'src/list.ts',
          line: 7,
          column: 52,
          description: "Write 'text'",
          edits: [
            {
              file: 'src/list.ts',
              range: { start: { line: 7, column: 53 }, end: { line: 7, column: 57 } },
              text: 'text',
            },
          ],
        },
      ],
    });
    expect(
      json.diagnostics.find((diagnostic: { code: string }) => diagnostic.code === 'TACTIQL1019').fix,
    ).toMatchObject({ suggested: true, description: "Write 'text'" });
    expect(readFileSync(join(dir, 'src', 'list.ts'), 'utf8')).toBe(list);
  });
});

describe('tactiql init: what it leaves for coding agents', () => {
  const { version } = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
  const start = `<!-- tactiql:start ${version} `;
  const end = '<!-- tactiql:end -->';
  // What `init --agents` wrote before sections had a hash.
  const oldGuide =
    '# tactiql: guide for coding agents\n\n| Code | Rule |\n| --- | --- |\n| TACTIQL2009 | Report it |\n';
  function app(files: Record<string, string> = {}): string {
    const dir = mkdtempSync(join(scratch, 'agents-'));
    // The repository's root: init looks no further up for a CLAUDE.md.
    mkdirSync(join(dir, '.git'));
    for (const [file, text] of Object.entries({ 'schema.graphql': 'type Query { hello: String }', ...files })) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    return dir;
  }
  const read = (dir: string, file: string) => readFileSync(join(dir, file), 'utf8');
  const init = async (dir: string, ...args: string[]) => {
    const result = await tactiqlIn(dir, 'init', '--json', ...args);
    expect(result.status).toBe(0);
    return result.json as { created: string[]; edited: string[]; decisions: string[] };
  };

  it("a section after the app's own rules, of 15 lines at most, with the file to copy and commands that run there", async () => {
    const dir = app({ 'AGENTS.md': '# Project rules\n\nUse tabs.', 'pnpm-lock.yaml': '' });
    expect((await init(dir)).edited).toEqual(['AGENTS.md']);
    const text = read(dir, 'AGENTS.md');
    expect(text.startsWith(`# Project rules\n\nUse tabs.\n\n${start}`)).toBe(true);
    const section = text.slice(text.indexOf(start));
    expect(section.trimEnd().split('\n').length).toBeLessThanOrEqual(15);
    for (const said of [
      '**Use it when**',
      "**Don't use it**",
      '**Copy** `src/Hello.tsx`',
      '`pnpm exec tsc --noEmit` and `pnpm exec tactiql check --json`',
      'inside `<QueryRoot>` (`src/QueryRoot.tsx`)',
    ])
      expect(section).toContain(said);
    // Run again: nothing to write.
    expect(await init(dir)).toMatchObject({ created: [], edited: [] });
  });

  // `tsc` alone checks nothing where tsconfig.json only references others, as create-vite writes it.
  it('names the command that type-checks this app', async () => {
    const project = JSON.stringify({ compilerOptions: { strict: true }, include: ['src'] });
    const references = JSON.stringify({ files: [], references: [{ path: './tsconfig.app.json' }] });
    const vite = app({ 'tsconfig.json': references, 'tsconfig.app.json': project });
    await init(vite);
    expect(read(vite, 'AGENTS.md')).toContain('with `npx --no -- tsc -p tsconfig.app.json --noEmit` and');
    const script = app({ 'package.json': JSON.stringify({ scripts: { typecheck: 'tsc -b' } }), 'yarn.lock': '' });
    await init(script);
    expect(read(script, 'AGENTS.md')).toContain('with `yarn run typecheck` and');
    // A config of another name, and a project with a space in its name.
    const named = app({
      'config/dev.json':
        '{ "schema": "../schema.graphql", "output": "../src/graphql.ts", "tsconfig": "../app types.json" }',
      'app types.json': project,
    });
    await init(named, '--config', 'config/dev.json');
    expect(read(named, 'AGENTS.md')).toContain(
      '`npx --no -- tsc -p "app types.json" --noEmit` and `npx --no -- tactiql check --json --config config/dev.json`',
    );
  });

  it('keeps naming the same module to copy while that starts a query', async () => {
    const dir = app();
    await init(dir);
    const query = read(dir, 'src/Hello.tsx');
    writeFileSync(
      join(dir, 'src/A.tsx'),
      query.replace('{ startQuery }', '{ startQuery as start }').replace('startQuery()', 'start()'),
    );
    // Not one: a comment, and a hook of that name from elsewhere.
    writeFileSync(join(dir, 'src/0.tsx'), "// import { startQuery } from './graphql';\n");
    writeFileSync(join(dir, 'src/00.tsx'), `/*\n${query}*/\n`);
    writeFileSync(join(dir, 'src/1.tsx'), "import { startQuery } from 'other';\nstartQuery();\n");
    expect((await init(dir)).edited).toEqual([]);
    writeFileSync(join(dir, 'src/Hello.tsx'), '');
    await init(dir);
    expect(read(dir, 'AGENTS.md')).toContain('**Copy** `src/A.tsx`');
  });

  it('replaces an earlier section and nothing around it, also after a start marker whose end was deleted', async () => {
    const dir = app({
      'AGENTS.md': `<!-- tactiql:start 0.0.1 -->\nhalf a section\n\nNever deploy on Friday.\n\n<!-- tactiql:start -->\n${oldGuide}${end}\n\nUse tabs.\n`,
    });
    await init(dir);
    const text = read(dir, 'AGENTS.md');
    expect(text).toMatch(
      /^<!-- tactiql:start 0\.0\.1 -->\nhalf a section\n\nNever deploy on Friday\.\n\n<!-- tactiql:start /,
    );
    expect(text.endsWith(`${end}\n\nUse tabs.\n`)).toBe(true);
    expect(text).not.toContain('guide for coding agents');
    // With no whole section there, one is added after it all, and the next run finds that one.
    const half = app({ 'AGENTS.md': '<!-- tactiql:start 0.0.1 -->\nhalf a section\n\nNever deploy on Friday.\n' });
    await init(half);
    const once = read(half, 'AGENTS.md');
    await init(half);
    expect(read(half, 'AGENTS.md')).toBe(once);
    expect(once).toContain('Never deploy on Friday.');
  });

  it('takes a sentence that names the markers for text, not for a section', async () => {
    const own =
      'What `<!-- tactiql:start -->` opens is generated.\n\nNever deploy on Friday.\n\nIt ends at `<!-- tactiql:end -->`.\n';
    const dir = app({ 'AGENTS.md': own });
    await init(dir);
    expect(read(dir, 'AGENTS.md').startsWith(`${own}\n${start}`)).toBe(true);
  });

  it('takes an example in a code block for text, and finds a section after a byte order mark', async () => {
    const example = `Generated sections look like this:\n\n~~~md\n<!-- tactiql:start 0.0.1 -->\nText.\n${end}\n~~~\n`;
    const dir = app({ 'AGENTS.md': example });
    await init(dir);
    expect(read(dir, 'AGENTS.md').startsWith(`${example}\n${start}`)).toBe(true);
    const marked = app({ 'AGENTS.md': `\uFEFF<!-- tactiql:start 0.0.1 -->\n${oldGuide}${end}\n` });
    await init(marked);
    expect(read(marked, 'AGENTS.md')).toBe(`\uFEFF${read(dir, 'AGENTS.md').slice(example.length + 1)}`);
    // A line that ends in the other fence character closes nothing; a block never closed hides what follows.
    const mixed = `\`\`\`\n\`\`\`~\n<!-- tactiql:start -->\n${oldGuide}${end}\n\`\`\`\n`;
    const other = app({ 'AGENTS.md': mixed });
    await init(other);
    expect(read(other, 'AGENTS.md').startsWith(`${mixed}\n${start}`)).toBe(true);
    const open = app({ 'AGENTS.md': '```\nnpm test\n' });
    expect((await init(open)).decisions).toContainEqual(
      expect.stringContaining('ends in a code block that is not closed'),
    );
    expect(read(open, 'AGENTS.md')).toBe('```\nnpm test\n');
  });

  it('leaves a section the user changed, and says so; one a formatter wrapped is not changed', async () => {
    const dir = app();
    await init(dir);
    const written = read(dir, 'AGENTS.md');
    writeFileSync(join(dir, 'AGENTS.md'), written.replace(end, `- Our rule.\n${end}`));
    const again = await init(dir);
    expect(again.edited).toEqual([]);
    expect(again.decisions).toContainEqual(
      expect.stringContaining('Agents: left the tactiql section of AGENTS.md as it is: changed since init wrote it.'),
    );
    expect(read(dir, 'AGENTS.md')).toContain('- Our rule.');
    // The guide of a version without hashes, with a line of the app's after it.
    const old = `<!-- tactiql:start 0.1.0 -->\n${oldGuide}\nNever deploy on Friday.\n${end}\n`;
    const added = app({ 'AGENTS.md': old });
    expect((await init(added)).edited).toEqual([]);
    expect(read(added, 'AGENTS.md')).toBe(old);
    const wrapped = written.replace('Paths and commands', '\nPaths and commands');
    writeFileSync(join(dir, 'AGENTS.md'), wrapped);
    expect(await init(dir)).toMatchObject({ created: [], edited: [] });
    // Unchanged but for the wrapping, it is replaced by another version's init.
    writeFileSync(join(dir, 'AGENTS.md'), wrapped.replace(start, '<!-- tactiql:start 0.0.1 '));
    expect((await init(dir)).edited).toEqual(['AGENTS.md']);
    expect(read(dir, 'AGENTS.md')).toBe(written);
  });

  it('leaves what it cannot read or write, says so, and does the rest', async () => {
    const latin = Buffer.from('R\xe8gles\n', 'latin1');
    const dir = app();
    writeFileSync(join(dir, 'AGENTS.md'), latin);
    writeFileSync(join(dir, '.claude'), '');
    const { created, decisions } = await init(dir, '--skills');
    expect(readFileSync(join(dir, 'AGENTS.md'))).toEqual(latin);
    expect(decisions).toContainEqual(expect.stringContaining('Agents: AGENTS.md is not UTF-8; left as it is.'));
    expect(decisions).toContainEqual(
      expect.stringMatching(/^Agents: could not write \.claude\/skills\/tactiql-diagnose\/SKILL\.md \(\w+\)/),
    );
    expect(created).toContain('.agents/skills/tactiql-query/SKILL.md');
    const directory = app({ 'AGENTS.md/x': '' });
    expect((await init(directory)).decisions).toContainEqual(
      'Agents: could not write AGENTS.md (EISDIR); the rest is done.',
    );
    // Plain English in UTF-16 is valid UTF-8, with a NUL after each letter.
    const wide = app();
    writeFileSync(join(wide, 'AGENTS.md'), Buffer.from('Use tabs.\n', 'utf16le'));
    expect((await init(wide)).edited).toEqual([]);
    // Links: one that goes in a circle, and one to another package's file, where these paths are wrong.
    const links = app({ '../shared.md': 'Theirs.\n' });
    symlinkSync('CLAUDE.md', join(links, 'CLAUDE.md'));
    symlinkSync(join('..', 'shared.md'), join(links, 'AGENTS.md'));
    expect((await init(links)).decisions).toContainEqual(
      expect.stringContaining('AGENTS.md is a link to ../shared.md, outside this directory; left as it is.'),
    );
    expect(read(links, '../shared.md')).toBe('Theirs.\n');
  });

  it('writes a skill once where one skills directory is a link to the other, and a dry run says the same', async () => {
    const dir = app({ '.claude/settings.json': '{}' });
    symlinkSync(join('..', '.agents', 'skills'), join(dir, '.claude', 'skills'));
    const dry = await init(dir, '--skills', '--dry-run');
    const { created } = await init(dir, '--skills');
    expect(created).toEqual(dry.created);
    expect(created.filter((file) => file.endsWith('tactiql-query/SKILL.md'))).toHaveLength(1);
    expect(read(dir, '.agents/skills/tactiql-query/SKILL.md')).toContain('name: tactiql-query');
  });

  it('keeps the line ends of a file with CRLF', async () => {
    const dir = app({ 'AGENTS.md': '# Rules\r\n\r\nUse tabs.\r\n' });
    await init(dir);
    expect(read(dir, 'AGENTS.md')).not.toMatch(/(?<!\r)\n/);
    expect((await init(dir)).edited).toEqual([]);
  });

  // Claude Code does not read AGENTS.md where there is a CLAUDE.md that does not import it.
  it('puts the section into a CLAUDE.md too, unless that reads the AGENTS.md here', async () => {
    const dir = app({ 'CLAUDE.md': 'Use tabs.\n' });
    expect(await init(dir)).toMatchObject({ created: expect.arrayContaining(['AGENTS.md']), edited: ['CLAUDE.md'] });
    expect(read(dir, 'CLAUDE.md')).toBe(`Use tabs.\n\n${read(dir, 'AGENTS.md')}`);
    for (const [file, text] of [
      ['CLAUDE.md', '@AGENTS.md\n'],
      ['.claude/CLAUDE.md', 'Rules: @../AGENTS.md\n'],
    ] as const) {
      const imports = app({ [file]: text });
      await init(imports);
      expect(read(imports, file)).toBe(text);
    }
    // Named in code, it is no import.
    for (const text of ['~~~\n@AGENTS.md\n~~~\n', '@AGENTS.md.example\n'])
      expect((await init(app({ 'CLAUDE.md': text }))).edited).toEqual(['CLAUDE.md']);
    const named = app({ 'CLAUDE.md': 'We have no `@AGENTS.md`.\n' });
    expect((await init(named)).edited).toEqual(['CLAUDE.md']);
    // An import added later: the section it has is still kept up to date.
    writeFileSync(
      join(named, 'CLAUDE.md'),
      `@AGENTS.md\n${read(named, 'CLAUDE.md').replace(start, '<!-- tactiql:start 0.0.1 ')}`,
    );
    expect((await init(named)).edited).toEqual(['CLAUDE.md']);
    // One person's own file: said, not edited.
    const local = app({ 'CLAUDE.local.md': 'Mine.\n' });
    expect((await init(local)).decisions).toContainEqual(
      expect.stringContaining('Claude Code reads CLAUDE.local.md and not the AGENTS.md here.'),
    );
    expect(read(local, 'CLAUDE.local.md')).toBe('Mine.\n');
  });

  it('in a package of a monorepo, writes a CLAUDE.md that imports the AGENTS.md a CLAUDE.md above hides', async () => {
    const root = app({
      'CLAUDE.md': '@AGENTS.md\n',
      'AGENTS.md': 'Use tabs.\n',
      'apps/web/schema.graphql': 'type Query { hello: String }',
    });
    const web = join(root, 'apps/web');
    expect((await init(web, '--dry-run')).created).toContain('CLAUDE.md');
    const { created, decisions } = await init(web);
    expect(created).toContain('CLAUDE.md');
    expect(decisions).toContainEqual(
      expect.stringContaining('Claude Code reads ../../CLAUDE.md and not the AGENTS.md'),
    );
    expect(read(web, 'CLAUDE.md')).toBe('@AGENTS.md\n');
    expect(read(root, 'CLAUDE.md') + read(root, 'AGENTS.md')).toBe('@AGENTS.md\nUse tabs.\n');
    expect(await init(web)).toMatchObject({ created: [], edited: [] });
  });

  it('writes the skills where agents look, and replaces only what an init wrote', async () => {
    const dir = app({ 'pnpm-lock.yaml': '', '.agents/skills/tactiql-test/SKILL.md': 'from npx skills add\n' });
    // Asked for: without --skills there are none.
    expect((await init(dir)).created.join()).not.toContain('skills');
    const first = await init(dir, '--skills');
    const query = '.claude/skills/tactiql-query/SKILL.md';
    expect(first.created).toEqual(expect.arrayContaining([query, '.agents/skills/tactiql-query/SKILL.md']));
    // The setup is done, and only a Next.js app has server components.
    expect(first.created.join()).not.toMatch(/tactiql-(setup|server)/);
    const next = app({ 'package.json': JSON.stringify({ dependencies: { next: '16' } }) });
    expect((await init(next, '--skills')).created).toContain('.claude/skills/tactiql-server/SKILL.md');
    const written = read(dir, query);
    expect(written).toMatch(/^---\nname: tactiql-query\ndescription: .+\nmetadata: .+\n---\n/);
    expect(written).toContain('pnpm exec tactiql check');
    expect(written).not.toContain('npx --no');
    // Another version's file, untouched since: replaced. One with a change of the app's: kept, and said.
    const body = 'an older skill\n';
    const older = `---\nname: tactiql-query\n---\n${body}`;
    const hash = createHash('sha256').update(older.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);
    writeFileSync(join(dir, query), older.replace('\n---\n', `\nmetadata: { tactiql: "0.0.1 ${hash}" }\n---\n`));
    const mutation = '.claude/skills/tactiql-mutation/SKILL.md';
    writeFileSync(join(dir, mutation), `${read(dir, mutation)}\nOur rule.\n`);
    // One the app deleted: gone, unless they are asked for again.
    const deleted = '.claude/skills/tactiql-pagination/SKILL.md';
    rmSync(join(dir, deleted));
    expect(await init(dir)).toMatchObject({ created: [], edited: [query] });
    expect(read(dir, query)).toBe(written);
    const again = await init(dir, '--skills');
    expect(again).toMatchObject({ created: [deleted], edited: [] });
    expect(read(dir, mutation)).toContain('Our rule.');
    expect(read(dir, '.agents/skills/tactiql-test/SKILL.md')).toBe('from npx skills add\n');
    expect(again.decisions).toContainEqual(
      expect.stringMatching(
        /^Agents: left \.claude\/skills\/tactiql-mutation\/SKILL\.md, \.agents\/skills\/tactiql-test\/SKILL\.md as they are/,
      ),
    );
  });

  it('--dry-run names the files and writes none; --no-agents has neither', async () => {
    const dir = app();
    expect((await init(dir, '--dry-run')).created).toEqual(expect.arrayContaining(['AGENTS.md']));
    const without = await init(dir, '--no-agents');
    expect(without.created.join()).not.toMatch(/AGENTS|skills/);
    expect((await tactiqlIn(dir, 'init', '--no-agents', '--skills')).status).toBe(2);
    for (const file of ['AGENTS.md', '.claude', '.agents']) expect(existsSync(join(dir, file)), file).toBe(false);
  });
});

describe('tactiql check: the topics of the agents guide', () => {
  /** A project with one module per thing `check` points at, and modules that use none. */
  async function topicsProject(): Promise<string> {
    const dir = mkdtempSync(join(scratch, 'topics-'));
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    cpSync(join(fixture, '..', 'rsc', 'schema.graphql'), join(dir, 'schema.graphql'));
    write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: 'esnext',
          moduleResolution: 'bundler',
          jsx: 'preserve',
          noEmit: true,
          types: [],
        },
        include: ['src'],
      }),
    );
    write('src/runtime.d.ts', readFileSync(join(fixture, 'src', 'runtime.d.ts'), 'utf8'));
    write(
      'tactiql.config.json',
      JSON.stringify({ schema: 'schema.graphql', keyFields: false, serverComponents: true }),
    );
    write(
      'src/queries.ts',
      "import { defineQuery } from './graphql';\n\nexport const todoById = defineQuery((query, id: string) => query.todo({ id }));\n",
    );
    write(
      'src/Feed.tsx',
      "'use client';\nimport { startPages } from './graphql';\n\nexport function Feed() {\n  const feed = startPages((query, offset = 0) => query.todos({ limit: 10, offset }), (page, offset) => (page.length ? offset + 10 : null));\n  return <ul>{feed.pages.flat().map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;\n}\n",
    );
    write(
      'src/Add.tsx',
      "'use client';\nimport { startMutation } from './graphql';\n\nexport function Add() {\n  const mutation = startMutation();\n  return <button onClick={() => mutation.addTodo({ text: 'x' })}>Add</button>;\n}\n",
    );
    write(
      'src/app/page.tsx',
      "import { Hydrate } from '@tactiql/runtime/react';\nimport { getApi } from '../api';\nimport { todoById } from '../queries';\nimport { Feed } from '../Feed';\n\n" +
        "export default async function Page() {\n  const api = getApi();\n  const todo = await api.fetch(todoById, '1');\n  return <Hydrate api={api}><h1>{todo?.text}</h1><Feed /></Hydrate>;\n}\n",
    );
    write(
      'src/api.ts',
      "import { cache } from 'react';\nimport { connect } from './graphql';\n\nexport const getApi = cache(() => connect({ url: 'http://localhost/graphql', fetchOptions: { headers: { authorization: 'Bearer x' } } }));\n",
    );
    write(
      'src/Screen.test.tsx',
      "import { mockClient } from './graphql.testing';\n\nexport const client = mockClient({ query: { todo: { id: '1', text: 'x' } } });\n",
    );
    write(
      'src/Later.tsx',
      "'use client';\nimport { Suspense } from 'react';\nimport { startQuery } from './graphql';\nimport { todoById } from './queries';\n\n" +
        'export function Later({ id }: { id: string }) {\n  return <Suspense fallback={<p>…</p>}><Text id={id} /></Suspense>;\n}\n\nfunction Text({ id }: { id: string }) {\n  return <p>{startQuery(todoById, id)?.text}</p>;\n}\n',
    );
    // A <Suspense> around a component without a query of its own defers nothing.
    write(
      'src/Plain.tsx',
      "import { Suspense } from 'react';\n\nfunction Text() {\n  return <p>plain</p>;\n}\n\nexport function Plain() {\n  return <Suspense fallback={null}><Text /></Suspense>;\n}\n",
    );
    expect((await tactiqlIn(dir, 'codegen')).status).toBe(0);
    return dir;
  }

  const check = async (dir: string, ...args: string[]) =>
    answer(['check', ...args], await runHere(dir, ['check', ...args]));
  /** One project for the tests that change no module of it. */
  let unchanged: Promise<string> | undefined;
  const checkedProject = () => (unchanged ??= topicsProject());

  it('names the topics of what each checked module uses, and none for a module that uses none', async () => {
    const dir = await checkedProject();
    const expected: Record<string, string[]> = {
      'src/queries.ts': [],
      'src/Plain.tsx': [],
      'src/Feed.tsx': ['pagination'],
      'src/Add.tsx': ['mutations'],
      'src/app/page.tsx': ['server-components'],
      // A client with credentials, in a server components project.
      'src/api.ts': ['server-components', 'auth'],
      'src/Screen.test.tsx': ['testing'],
      'src/Later.tsx': ['later-parts'],
    };
    for (const [file, topics] of Object.entries(expected)) {
      const { json } = await check(dir, file, '--json');
      expect(json.topics, file).toEqual(topics);
    }
    // The whole project: each topic it uses once, in the guide's order (client-state has no syntax of its own: found by name only).
    expect((await check(dir, '--json')).json.topics).toEqual([
      'server-components',
      'auth',
      'pagination',
      'mutations',
      'testing',
      'later-parts',
    ]);
  });

  it('names again for a module with startQuery(object), later-parts for one whose operation has a part another module defers', async () => {
    // What only the compiled operations tell: the object's type makes startQuery(todo) a read by key, the <Later> is in another module.
    const dir = mkdtempSync(join(scratch, 'compiled-topics-'));
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    cpSync(join(fixture, '..', 'later', 'schema.graphql'), join(dir, 'schema.graphql'));
    write(
      'tsconfig.json',
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: 'esnext',
          moduleResolution: 'bundler',
          jsx: 'preserve',
          noEmit: true,
          types: [],
        },
        include: ['src'],
      }),
    );
    write('src/runtime.d.ts', readFileSync(join(fixture, 'src', 'runtime.d.ts'), 'utf8'));
    write('tactiql.config.json', JSON.stringify({ schema: 'schema.graphql', refetch: { Todo: 'todo' } }));
    write(
      'src/Details.tsx',
      "import { startQuery, type Todo } from './graphql';\n\nexport function Details({ todo }: { todo: Todo }) {\n  const more = startQuery(todo);\n  return <p>{more.done ? 'done' : 'open'}</p>;\n}\n",
    );
    write(
      'src/Selected.tsx',
      "import { Details } from './Details';\nimport { startQuery } from './graphql';\n\nexport function Selected({ id }: { id: string }) {\n  const todo = startQuery().todo({ id });\n  return todo && <Details todo={todo} />;\n}\n",
    );
    write(
      'src/Row.tsx',
      "import { Later, type Todo } from './graphql';\n\nfunction Comments({ todo }: { todo: Todo }) {\n  return <p>{todo.comments({ first: 2 }).length}</p>;\n}\n\n" +
        'export function Row({ todo }: { todo: Todo }) {\n  return <li>{todo.text}<Later pending="…"><Comments todo={todo} /></Later></li>;\n}\n',
    );
    write(
      'src/List.tsx',
      "import { startQuery } from './graphql';\nimport { Row } from './Row';\n\nexport function List() {\n  return <ul>{startQuery().todos.map((todo) => <Row key={todo.id} todo={todo} />)}</ul>;\n}\n",
    );
    expect((await tactiqlIn(dir, 'codegen')).status).toBe(0);
    const expected: Record<string, string[]> = {
      'src/Details.tsx': ['again'],
      'src/Selected.tsx': [],
      'src/Row.tsx': ['later-parts'],
      'src/List.tsx': ['later-parts'],
    };
    for (const [file, topics] of Object.entries(expected)) {
      const { json } = await check(dir, file, '--json');
      expect([file, json.diagnostics, json.topics]).toEqual([file, [], topics]);
    }
  });

  it('the text form ends with the commands; nothing of it with --json; nothing for a module without topics', async () => {
    const dir = await checkedProject();
    const text = await check(dir, 'src/Feed.tsx', 'src/Add.tsx');
    expect(text.stdout.trimEnd().split('\n').at(-1)).toBe(
      'More on what these files use: `npx --no -- tactiql agents pagination`, `npx --no -- tactiql agents mutations`',
    );
    const json = await check(dir, 'src/Feed.tsx', '--json');
    expect(json.stdout).not.toContain('More on what');
    expect(json.json.topics).toEqual(['pagination']);
    expect((await check(dir, 'src/queries.ts')).stdout).not.toContain('More on what');
  });

  it('a diagnostic names the topic of its cause', async () => {
    // A module added to the project: a project of its own.
    const dir = await topicsProject();
    writeFileSync(
      join(dir, 'src', 'Insert.tsx'),
      "'use client';\nimport { startMutation, startQuery } from './graphql';\n\n" +
        'export function Insert() {\n  const mutation = startMutation();\n  const todos = startQuery().todos({ limit: 5 });\n' +
        "  return <button onClick={() => mutation.addTodo({ text: 'x' }, { insert: { into: todos.filter((todo) => todo.done), value: { id: 'new', text: 'x' } } })}>Add</button>;\n}\n",
    );
    const { json } = await check(dir, 'src/Insert.tsx', '--json');
    expect(
      json.diagnostics.map((diagnostic: { code: string; topic?: string }) => [diagnostic.code, diagnostic.topic]),
    ).toEqual([['TACTIQL1127', 'mutations']]);
  });

  it('notes a section in AGENTS.md that another version wrote, once, without changing the exit code', async () => {
    const dir = await checkedProject();
    const { version } = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
    const notes = async () => {
      const text = await check(dir, 'src/queries.ts');
      const json = await check(dir, 'src/queries.ts', '--json');
      expect(json.status).toBe(text.status);
      return {
        text: text.stderr.split('\n').filter((line) => line.startsWith('Note: ')),
        json: json.json.notes,
        status: text.status,
      };
    };
    // No AGENTS.md, or one without tactiql's markers: nothing to say.
    expect(await notes()).toEqual({ text: [], json: undefined, status: 0 });
    writeFileSync(join(dir, 'AGENTS.md'), '# Rules\n\nUse tabs.\n');
    expect(await notes()).toEqual({ text: [], json: undefined, status: 0 });
    // This version's section: nothing either.
    expect((await tactiqlIn(dir, 'init')).status).toBe(0);
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toContain(`<!-- tactiql:start ${version} `);
    expect(await notes()).toEqual({ text: [], json: undefined, status: 0 });
    // One the app changed is the app's: init would leave it.
    const section = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
    const older = section.replace(`:start ${version} `, ':start 0.0.0-older ');
    writeFileSync(join(dir, 'AGENTS.md'), older.replace('Paths and commands', 'Our rule. Paths and commands'));
    expect(await notes()).toEqual({ text: [], json: undefined, status: 0 });
    // Another version's, and one written before markers had a version: once, naming the command.
    for (const [text, said] of [
      [older, 'version 0.0.0-older'],
      [
        '<!-- tactiql:start -->\n# tactiql: guide for coding agents\n\n| TACTIQL2009 | Report it |\n<!-- tactiql:end -->\n',
        'an earlier version',
      ],
    ] as const) {
      writeFileSync(join(dir, 'AGENTS.md'), text);
      const { text: printed, json, status } = await notes();
      expect(status).toBe(0);
      expect(printed).toEqual([
        `Note: AGENTS.md holds the tactiql section of ${said}; this is ${version}. Run "npx --no -- tactiql init" to write this version's.`,
      ]);
      expect(json).toEqual([printed[0]!.slice('Note: '.length)]);
    }
  });
});
