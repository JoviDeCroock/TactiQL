/**
 * The commands and the options the CLI takes: what `--help` says of each, and what the parser accepts.
 */
import { didYouMean, BECAUSE_KINDS, nearestNames, CHANGE_KINDS } from '@tactiql/compiler';
import { UsageError } from './errors.ts';
import { JSON_VERSION } from './context.ts';

interface Command {
  usage: string;
  summary: string;
  details?: string;
  example: string;
  /** Its own options block, for a command that takes none of the common options (`lsp`). */
  options?: string;
}

export const COMMANDS: Record<string, Command> = {
  init: {
    usage: 'tactiql init [--schema <file-or-url> [--header "Name: value"]...] [--dry-run] [--no-agents | --skills]',
    summary: 'Set TactiQL up in a project, an existing urql app included: config, schema module, Vite plugin',
    details:
      'Finds the schema (schema.graphql or another *.graphql file, here or in src/, graphql/, schema/); --schema <file>\n' +
      'takes an SDL file or a saved introspection result (.json); --schema <url> introspects an endpoint into\n' +
      'schema.graphql, sending each --header (write "Authorization: Bearer $TOKEN": the shell reads it from your\n' +
      'environment; tactiql writes it nowhere). Writes tactiql.config.ts (pointing at the tsconfig\n' +
      'that includes the generated module: a tsconfig.json that only references tsconfig.app.json is followed), the\n' +
      'generated module, src/QueryRoot.tsx and, with the config, a first component on a query field of the schema;\n' +
      'adds tactiql() to the Vite config when the edit is unambiguous and prints the two lines otherwise; finds the\n' +
      'app\'s urql Provider and client and adds no second one. Prints every decision. --dry-run prints the same and\n' +
      'writes nothing. For coding agents it adds a section of at most 15 lines to AGENTS.md, between markers, and to a\n' +
      'CLAUDE.md here that does not import it; --no-agents leaves it out. --skills adds skills for them too, in\n' +
      '.claude/skills and .agents/skills. Running it again updates what it wrote (the generated module, the section, the\n' +
      'skills that are there) and leaves what you changed.',
    example: 'tactiql init --schema https://api.example.com/graphql --header "Authorization: Bearer $API_TOKEN"',
  },
  codegen: {
    usage: 'tactiql codegen [--check] [--snapshot]',
    summary: 'Generate the TypeScript schema module from the GraphQL schema, and the operations snapshot',
    details:
      'Writes the schema module (output), and next to it graphql.cache.ts (Graphcache\'s possibleTypes and keys) when the\n' +
      'config opts in to that cache (graphcache: true). --check writes nothing and\n' +
      'exits 1 when a generated file is not what codegen would write (for CI). Warns (TACTIQL1250) when the installed\n' +
      'Graphcache is older than 8.1, which ignores possibleTypes.\n' +
      'The operations snapshot (tactiql.operations.graphql, the config\'s snapshot): every request the app sends, field by\n' +
      'field, with where each field is read and how many times it is fetched, for pull requests to show what a change\n' +
      'costs. Written when the config names it or the file is there; --snapshot writes it the first time. It compiles the\n' +
      'project, and is not written while the project has errors. After a merge conflict in it, run codegen: it never\n' +
      'reads the old one.',
    example: 'tactiql codegen --check',
  },
  diff: {
    usage: 'tactiql diff [files...] [--base <ref>] [--json | --markdown] [--fail-on <kinds>]',
    summary: 'Say what a change costs on the network: the operations against the base branch\'s snapshot',
    details:
      'Compiles the working tree\'s operations and compares them with the snapshot committed at the base, read with git\n' +
      'show (no checkout, no install): by default where this branch left origin/HEAD (its merge base), which the first\n' +
      'line names; --base <ref> names another branch or commit (its merge base with HEAD). Most expensive first: a new\n' +
      'request, a field fetched per item of a list (with the page size, and why every item when one item was picked out\n' +
      'of the list), a field fetched always that was under @include, a query a mutation now has asked again, a field,\n' +
      'arguments changed, a field a read elsewhere puts in a mutation\'s response (mutationResults: \'shared\'), then a\n' +
      'field put under @include, a query a mutation now patches, a field the schema now deprecates, removed fields and\n' +
      'operations; a changed persisted id once per operation. A field or request that comes says the deprecated fields\n' +
      'in it. --markdown: a summary line per operation with the details folded, for a pull request comment. --json:\n' +
      '{ base: { ref, commit, mergeBase }, operations: [{ name, kind, at, status, id?: { before, after }, changes: [{\n' +
      'kind, field?, path?, perItemOf?, provenance?, everyItem?, because?, before?, after?, query?, deprecated? }] }],\n' +
      `counts }. Exit code 0, or 1 with --fail-on <kinds> (comma-separated: ${CHANGE_KINDS.join(', ')}) when a change of\n` +
      'one of them is there. A base without a snapshot: says how to get one, exit code 0.\n' +
      'Files given: what an edit of them costs. Only the operations they start, those their fragments are part of, one\n' +
      'removed from them, and the mutations whose changes name those queries or their reads; the first line names the\n' +
      'files, --json adds files, --fail-on counts only these. The same whole check: every change, nothing left out.',
    example: 'tactiql diff --base origin/main --markdown',
  },
  check: {
    usage: 'tactiql check [files...] [--fix | --watch [--poll [ms]]]',
    summary: 'Analyze the project, or only the given modules and what their queries spread',
    details:
      'Exit code 0: no errors. 1: there are errors. 2: usage or config problem.\n' +
      '--watch checks the project again on every change (its files, the tsconfig, the schema, the config) and prints\n' +
      'what changed and a summary line; --json: one line per check, the envelope plus changed (the files) and\n' +
      'configError if a config edit failed (ok is false, operations use the previous config). Ctrl-C exits with 1 on errors.\n' +
      'An unreadable initial config or schema gives an error and no operations. Checking resumes when you fix the file.\n' +
      'It follows the file system\'s events and also looks at every file\'s time once a second, for an event that comes late\n' +
      'or never. --poll [ms]: no file system events, only looking, every ms (1000 by default): for a network volume.\n' +
      '--fix applies the edits of every diagnostic that has a fix (a fix whose edits overlap another\'s waits for the\n' +
      'next round, up to 10), prints each fix and the files it changed (--json: fixed), then checks again: the exit\n' +
      'code is that check\'s. A fix of the config file (TACTIQL1147) regenerates the schema module. A suggested fix\n' +
      '(TACTIQL1019\'s nearest field, a guess) is not applied: each is printed with what it would write (--json: suggested).\n' +
      'Checking a module that only has fragments reports its own problems; problems of a fragment inside a query\n' +
      '(arguments, conflicts) are reported for the module that starts the query. The operations of other modules\n' +
      'that its reads are part of (the query of a hook it reads from) are checked too and listed (--json: feeds).',
    example: 'tactiql check src/TodoList.tsx --json',
  },
  print: {
    usage: 'tactiql print [files-or-names...] [--json --fields] [--opportunities] | tactiql print [files...] --fixture <Component> [--type <Name>]',
    summary: 'Print the GraphQL documents: what each component fetches',
    details:
      'Arguments that are files select the operations and fragments of those modules; other arguments select\n' +
      'operations whose name contains them. A fragment prints as the operations that include it send it (what\n' +
      'callers and callbacks read merged in, one copy per set of argument values); a merged fragment says where\n' +
      'its fields landed. Each operation lists the object types its response can contain (typenames): a mutation\n' +
      'returning one of them refetches it. With --json: name, kind, id, document, variables (GraphQL type and the\n' +
      'source expression each is computed from), rootFields (the response key of each root field), typenames and the\n' +
      'fragments each operation includes, with their modules; each fragment as written (document, with its\n' +
      'arguments in the syntax of the fragment arguments RFC) and as sent (sent).\n' +
      'A field no read selected is commented with why it is there (key, the call, for the cache, ...). --json --fields\n' +
      'adds fields to each operation: a row per field, { path, on, field, when?, because: [{ kind, ... }] } (kinds:\n' +
      `${BECAUSE_KINDS.join(', ')}); path by response keys, as \`why --brief\` rows have it. With --fields the exit\n` +
      'code is about the operations asked for: 0 when they compiled, whatever other modules have (errors: their\n' +
      'count), 1 when a module given or one they are built from has an error; nothing to print is 0.\n' +
      '--opportunities compares the selected queries. It shows matching root fields and lists needed by only some readers of a shared definition.\n' +
      'Check runtime values, cache policy and error boundaries before combining requests.\n' +
      '--fixture <Component>: the smallest object each parameter of the component that receives schema data reads\n' +
      '(with the fragments it spreads), as a mock() call of @tactiql/runtime/testing to paste into a test; for a live\n' +
      'query the component reads itself, a mockLive(current, mock<T>(...)) call. A value of\n' +
      'an interface or union is printed as one of its object types (the first one the component narrows to), with\n' +
      'that type\'s fields; a comment names the others, and --type <Name> prints that one instead. A list prop is\n' +
      'printed as a list ([mock<Todo>(...)]); a custom scalar as a value of its configured type, listed in\n' +
      '{ scalars } so mock() hands it out as it is. --json adds parameter ({ index, property }), list (how many\n' +
      'lists) and needs (fields given `undefined as never`: a type the compiler cannot make a value of).\n' +
      'A function that starts a query (there or in the components it renders, the hooks it calls) prints the\n' +
      'mockClient({ query, subscription }) call of the generated graphql.testing.ts that answers every query below\n' +
      'it: what the documents select, each field once (a plain value answers every alias and argument), lists of\n' +
      'one, the same placeholders, as a const: const fixture = { ... } satisfies ClientFixture (satisfies keeps\n' +
      'literal types a const alone widens); render <Provider value={mockClient(fixture)}><Screen /></Provider>. Files\n' +
      'given narrow where the function is looked for. --json adds screen ({ code, const, operations, import }).',
    example: 'tactiql print src/TodoList.tsx --json',
  },
  why: {
    usage: 'tactiql why <file>:<line>[:<column>] [--brief]',
    summary: 'Explain where the reads at a position or on a line end up, or why they cannot be traced',
    details:
      'Prints the field a read selects, the fragment or operation it lands in, the response path, and every\n' +
      'operation that includes it through which fragments, and when that operation fetches it: the @include\n' +
      'variables on the way, what each is computed as, and where its guards are written. Lines and columns start at 1; a column anywhere in\n' +
      '"todo.author.avatar({ size: 48 })" past "author" means avatar. Without a column, explains every read on the line.\n' +
      'Each answer has a kind: read (selected), untraced (an error: which hop was lost), structural (a value typed\n' +
      'like { name: string }: selected where callers pass schema data in, listed with their positions), or none\n' +
      '(no read there: the nearest read on the line is named). A line without reads lists its calls (array methods,\n' +
      'functions) and what each does with schema data. --brief: one row per read and operation that includes it:\n' +
      'line, column, text, kind, operation, path, when (its conditions), and lost (the expression the compiler could not follow).\n' +
      'why Type.field: every read of the field in the project, with the operations that fetch it because of it.',
    example: 'tactiql why src/TodoItem.tsx:5 --brief --json',
  },
  at: {
    usage: 'tactiql at <file>[:<line>[:<column>]] [--reads | --resolve]',
    summary: 'What the editor shows at a position: the read\'s operations, the schema\'s definition, the reads of the field',
    details:
      'Takes a position as tools print it: file:line:column, file(line,column) (tsc), file:line:column-line:column (its\n' +
      'start), file:line; the file relative to here or to the project root. Lines and columns start at 1, as diagnostics\n' +
      'and grep -n count them. At a read: its field and the fragment or operation it lands in, each operation that fetches\n' +
      'it with when and how many objects (up to 50 todos · at most 250), where the schema defines the field (file:line:column,\n' +
      'description, deprecation), and how many reads of the field the project has; --reads lists them as "why Type.field"\n' +
      'does. A read the compiler does not follow says its error. Without a column: every read on the line. On a field of\n' +
      'the generated module: the schema and the reads. Nothing read there: says so and names the nearest reads, exit 1.\n' +
      'A file alone: each request it starts and each fragment it makes, with its fields and lists; --resolve adds the\n' +
      'operations each fragment is part of and what the queries do after each mutation (a whole check).\n' +
      '--json: { file, line, column?, reads: [{ line, column, text, fields, landsIn?, deprecated?, operations?, error?,\n' +
      'schema, fieldReads }], nearest? }; a file alone: { file, lenses: [{ name, kind, line, column, title, ... }] }.\n' +
      'Exit code 0; 1 when nothing is read there or the read is not followed; 2 for a usage problem. "tactiql why" at the\n' +
      'same position traces the read through every fragment to each operation.',
    example: 'tactiql at src/TodoItem.tsx:27:56 --reads',
  },
  usage: {
    usage: 'tactiql usage [Type...] [--unused | --deprecated]',
    summary: 'What the app fetches of the schema, for the API\'s owner: each field, the unused ones, the deprecated ones in use',
    details:
      'Every field of the schema the app\'s operations fetch (not those of tests), by type: the reads in the code that\n' +
      'make it fetched (and the modules they are in), the operations that fetch it, a key field fetched with no read.\n' +
      '--unused: the fields of the types the app fetches that no operation fetches. --deprecated: the deprecated\n' +
      'fields it fetches, with every read of each. Types given narrow it to them. Only this app is seen, not other\n' +
      'clients of the API. Where schema data goes that the compiler cannot follow (a library typed any, TACTIQL1352;\n' +
      'JSON.stringify of it whole, TACTIQL1351; a read it lost), any field of those types may be read: those places\n' +
      'are listed under "Not known", and --unused exits 1 while there are any (its list is then incomplete).\n' +
      '--json gives fetched, unused, deprecated, notKnown and incomplete. One check of the project. Before a change:\n' +
      'tactiql impact <next schema> says what it does to the app, read by read.',
    example: 'tactiql usage Todo --unused',
  },
  impact: {
    usage: 'tactiql impact <next-schema...> [--project <config>]... [--fail-on breaking|meaning|deprecated] | tactiql impact <next-schema...> --manifest <file>... --schema <current>',
    summary: 'What a proposed schema change does to the app, read by read: what breaks, what gets something else, what is safe',
    details:
      'The next schema is read as the config reads its schema: SDL files, or an introspection result (.json). Each change\n' +
      'from the current schema is said with what depends on it: the reads (as "tactiql why Type.field" prints them),\n' +
      'the requests that fail against the next schema and not the current one (GraphQL\'s own validation, said in its\n' +
      'words), the code that names a field without a request (a mutation\'s patch, an insert value), the key fields the\n' +
      'cache finds objects by, and the directives the config\'s operationDirectives sends. Breaking: a request fails,\n' +
      'or code reads or writes a field that is gone. May break: only places the compiler cannot follow the data\n' +
      '(TACTIQL1001, 1351, 1352) may read it: never said to be safe. Changes what it gets: a field that may now be null,\n' +
      'another type, a default, an enum value; where TypeScript reports the code that does not handle it once the\n' +
      'schema module is generated, it says so. Deprecated and read. Safe: removed fields no request fetches, additions.\n' +
      '--project <config>, repeated: one report for several apps on one schema (each line says its project).\n' +
      '--manifest <file>, repeated, with --schema <current>: the documents of released builds instead of the source, in\n' +
      'a repository with no config and no TypeScript; beside --project, the requests deployed builds still send that\n' +
      'the source no longer does. --json: { against, projects, counts, changes: [{ kind, coordinate, change, severity,\n' +
      'typescript?, reads, requests, mentions, sends, notKnown }], safe, current, incomplete }. Exit code 0; 1 when a\n' +
      'change is at the --fail-on level or worse (default breaking: breaking and may break); 2 for a schema it cannot\n' +
      'read or a usage problem. One check of each project.',
    example: 'tactiql impact ../api/next.graphql',
  },
  transform: {
    usage: 'tactiql transform [files...] (--out-dir <dir> | --stdout) [--verify]',
    summary: 'Write the compiled modules, for build systems without a plugin (a plain tsc pipeline)',
    details:
      'Compiles the given modules, or the whole project (its modules, its own declaration files and the generated\n' +
      'schema module; not the declarations of a linked package), into --out-dir at the same paths relative to the root\n' +
      '(a shared package\'s modules outside it: by their path from the directory above both), with a source map next\n' +
      'to each compiled module; then compile that directory with anything. Compiled TypeScript reads response keys\n' +
      'its types do not name, so it starts with // @ts-nocheck: type-check the sources (npx --no -- tsc --noEmit),\n' +
      'not the output.\n' +
      '--stdout prints one compiled module. Nothing is written when there are errors (exit code 1).\n' +
      "Documents are stripped as persisted.stripDocuments says; 'production' when NODE_ENV is production.\n" +
      '--verify compiles the development check of hoisted arguments in. The manifest: "tactiql persist".\n' +
      "A module's output depends on other files: a query's document holds what the modules that read its data read\n" +
      'and the fragments of the components it renders, and the compiler follows the types those modules import (a\n' +
      'constant used as a key, an interface, a Pick<> alias), the schema and the tsconfig. A pipeline that keeps\n' +
      'outputs between runs keys each module on its own text and its --json "dependencies", and when a file changes\n' +
      'transforms again: that file, the modules whose dependencies list it, and the modules in its "dependents" as the\n' +
      'run after the change reports them (a module that starts running a definition is not among its dependencies yet).',
    example: 'tactiql transform --out-dir build/compiled && npx --no -- tsc -p build/compiled',
  },
  persist: {
    usage: 'tactiql persist [file]',
    summary: 'Write the persisted operations manifest ({ id: document })',
    example: 'tactiql persist dist/persisted-operations.json',
  },
  agents: {
    usage: 'tactiql agents [topic] [--topics | --all]',
    summary: 'Print the guide for coding agents, or one of its topics',
    details:
      'Without arguments: the guide, with the list of topics at its top. A topic (or one of its other names, such as\n' +
      'sign-in for auth or load-more for pagination) prints that topic; --topics lists them, one line each; --all\n' +
      'prints the guide and every topic. An unknown name prints the list (exit code 2). "tactiql init" writes a short\n' +
      'section into AGENTS.md that points here; "tactiql check" notes when that section is another version\'s.',
    example: 'tactiql agents sign-in',
  },
  lsp: {
    usage: 'tactiql lsp --stdio',
    summary: 'Run the language server: diagnostics of unsaved edits in the editor, and the fixes as code actions',
    details:
      'Speaks the language server protocol on stdin and stdout, for an editor that starts it for TypeScript files. Each\n' +
      'project (the nearest tactiql config above an open file) gets a checker of its own, started when its first file\n' +
      'opens and stopped 30 seconds after its last one closes. After each change it reports what the edited module\n' +
      'reads; when you stop typing, what the queries of every open file fetch; on save, the whole project. It writes\n' +
      'nothing: the schema module, when the one on disk is out of date, is generated in memory. --stdio is the only\n' +
      'transport.',
    example: 'tactiql lsp --stdio',
    options: `Options:
  --stdio           Speak the protocol on stdin and stdout (required: the only transport)
  -h, --help        Show help`,
  },
  explain: {
    usage: 'tactiql explain [code]',
    summary: 'Explain a diagnostic code and how to fix it; lists all codes without one',
    example: 'tactiql explain TACTIQL1001',
  },
};

/** What `tactiql lsp` takes besides `--help`: it reads no config and prints no JSON of its own. */
export const LSP_OPTIONS = ['--stdio'];

/** The options every command but `lsp` is parsed with (`parseArgs`). */
export const PARSED = {
  config: { type: 'string' },
  cwd: { type: 'string' },
  json: { type: 'boolean' },
  agents: { type: 'boolean' },
  'no-agents': { type: 'boolean' },
  skills: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  schema: { type: 'string' },
  header: { type: 'string', multiple: true },
  brief: { type: 'boolean' },
  reads: { type: 'boolean' },
  resolve: { type: 'boolean' },
  unused: { type: 'boolean' },
  deprecated: { type: 'boolean' },
  fields: { type: 'boolean' },
  opportunities: { type: 'boolean' },
  'out-dir': { type: 'string' },
  stdout: { type: 'boolean' },
  verify: { type: 'boolean' },
  watch: { type: 'boolean' },
  poll: { type: 'string' },
  fixture: { type: 'string' },
  type: { type: 'string' },
  check: { type: 'boolean' },
  fix: { type: 'boolean' },
  topics: { type: 'boolean' },
  all: { type: 'boolean' },
  snapshot: { type: 'boolean' },
  base: { type: 'string' },
  markdown: { type: 'boolean' },
  'fail-on': { type: 'string' },
  manifest: { type: 'string', multiple: true },
  project: { type: 'string', multiple: true },
  version: { type: 'boolean', short: 'v' },
  help: { type: 'boolean', short: 'h' },
} as const;

/** The options a command takes, as its help would name them: what its parser accepts. */
export function optionsTaken(command: string): string[] {
  if (command === 'lsp') return [...LSP_OPTIONS, '--help', '-h'];
  return [...Object.keys(PARSED).filter((name) => name !== 'version').map((name) => `--${name}`), '-h'];
}

const OPTIONS = `Options:
  --json            Print one JSON object on stdout ({ "version": ${JSON_VERSION}, "ok": ..., "diagnostics": [...] }),
                    also when the command cannot run (a usage or config problem, exit code 2)
  --config <file>   Config file (default: tactiql.config.{ts,mts,mjs,js,json} in the directory). Relative paths
                    in it (schema, output, tsconfig, manifest) resolve against the config file's directory
  --cwd <dir>       Directory to run in
  -h, --help        Show help`;

const RUNNERS = `Run tactiql in the package that has the config and depends on @tactiql/cli: npx --no -- tactiql, pnpm exec tactiql, yarn tactiql
or bunx --no-install tactiql. Never plain npx tactiql: where @tactiql/cli is not installed, it downloads and runs an unrelated
package of that name.`;

export function help(command?: string): string {
  const entry = command ? COMMANDS[command] : undefined;
  if (entry) {
    return `${entry.usage}\n\n${entry.summary}.\n${entry.details ? `\n${entry.details}\n` : ''}\nExample:\n  ${entry.example}\n\n${entry.options ?? OPTIONS}\n\n${RUNNERS}\n`;
  }
  const name = (usage: string) => usage.slice('tactiql '.length);
  const width = Math.max(...Object.values(COMMANDS).map((value) => name(value.usage).length));
  const lines = Object.values(COMMANDS).map((value) => `  ${name(value.usage).padEnd(width)}  ${value.summary}`);
  return `tactiql <command> [options]\n\nCommands:\n${lines.join('\n')}\n\n${OPTIONS}\n  -v, --version     Print the installed CLI version\n\n${RUNNERS}\n\nRun "tactiql <command> --help" for an example.\n`;
}

/** `Unknown command "chek". Did you mean "check"?`, then what follows. */
export function unknownCommand(command: string, after: string): UsageError {
  const nearest = nearestNames(command, Object.keys(COMMANDS));
  return new UsageError(`Unknown command "${command}".${didYouMean(nearest)}${after}`, 'usage', undefined, nearest);
}

/** What the parser read for a command, as `run` hands it on. */
export interface CommandOptions {
  config?: string | undefined;
  agents?: boolean | undefined;
  noAgents?: boolean | undefined;
  skills?: boolean | undefined;
  dryRun?: boolean | undefined;
  schema?: string | undefined;
  header?: string[] | undefined;
  brief?: boolean | undefined;
  reads?: boolean | undefined;
  resolve?: boolean | undefined;
  fields?: boolean | undefined;
  opportunities?: boolean | undefined;
  outDir?: string | undefined;
  stdout?: boolean | undefined;
  verify?: boolean | undefined;
  watch?: boolean | undefined;
  fixture?: string | undefined;
  type?: string | undefined;
  check?: boolean | undefined;
  fix?: boolean | undefined;
  topics?: boolean | undefined;
  all?: boolean | undefined;
  snapshot?: boolean | undefined;
  base?: string | undefined;
  markdown?: boolean | undefined;
  failOn?: string | undefined;
  poll?: string | undefined;
  unused?: boolean | undefined;
  deprecated?: boolean | undefined;
  manifest?: string[] | undefined;
  project?: string[] | undefined;
}
