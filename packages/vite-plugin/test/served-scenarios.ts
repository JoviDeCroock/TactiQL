/**
 * The scenarios of edits a running tool must follow (`served.test.ts`, the unplugin's `served.test.ts`):
 * each a list of steps on the project of `served.ts`, with what each step's comparison leaves out, and
 * the type checker each runs on with each tool.
 */
import type { BackendName } from '@tactiql/compiler';
import { join } from 'node:path';
import { AVATAR, read, remove, replace, write } from './served.ts';
import { touch } from './watching.ts';

export type Step = readonly [label: string, apply: (root: string) => void | Promise<void>, options?: StepOptions];
export interface StepOptions {
  /**
   * What is served stays what the last step's cold build compiled (a config that does not
   * load: the tool keeps the last one that did; a cold build fails).
   */
  keepsLast?: true;
  /** It changes nothing a cold build compiles (otherwise a step that does is a mistake in the scenario). */
  same?: true;
  /**
   * Only these modules are compared after it: the cold build fails in them, and what it
   * compiles elsewhere depends on the order the program met the files in (the steps after
   * that fix it compare everything).
   */
  only?: readonly string[];
  /**
   * Files it writes (from the root) that the tool's watcher never reports, as when one is
   * written while the watcher looks away (Rollup adds its directories again after each
   * build, and takes a file it finds then as one that was always there): the tool is not
   * told, so nothing is compared after it. The next step's edit, of any module, must bring
   * them in.
   */
  unreported?: readonly string[];
}
export interface Scenario {
  readonly name: string;
  readonly steps: readonly Step[];
  /** The tools it runs with, when not all (one that cannot resolve what it needs). */
  readonly tools?: readonly Tool[];
  /**
   * Its edits change only the code inside modules that are there, no file, import, schema or config: which
   * modules compile again is then the session's answer, the same for every tool. `toolsOf` gives it two tools.
   */
  readonly bodies?: true;
}
export type Tool = 'vite' | 'rollup' | 'esbuild' | 'webpack';

/**
 * The tools a scenario runs with. All, where what the tool reports or resolves is part of it. One of edits to
 * `bodies` runs with Vite and one of the others, in turn: that each tool serves again a module the session names,
 * edited or not, is held by the scenarios that run with all ("a diagnostic caused in another module", "a site that
 * starts passing keys of its own", "a type changes but no document does").
 */
export function toolsOf(scenario: Scenario): readonly Tool[] {
  if (!scenario.bodies) return scenario.tools ?? ['vite', 'rollup', 'esbuild', 'webpack'];
  const turn = scenarios.filter((each) => each.bodies).indexOf(scenario) % 3;
  return ['vite', (['rollup', 'esbuild', 'webpack'] as const)[turn]!];
}

/**
 * The type checker a scenario runs on with a tool: a scenario runs once on each of its tools
 * (`toolsOf`), and on both backends across them. The Vite dev server takes one backend, the unplugin tools
 * (Rollup, esbuild, the webpack model) the other, alternating by scenario, so each tool meets
 * both. What a tool serves depends on the backend only through the session, which hands every
 * change to the checker the same way whichever tool reported it (`BuildSession.changed`,
 * `Compiler.update`); the session's incremental compiles are compared with cold builds on both
 * backends by the compiler's edit matrix (`editMatrixCut.test.ts`). The unplugin tools share a
 * backend so they share each step's cold build (`cold`).
 */
export function backendFor(scenario: Scenario, tool: Tool): BackendName {
  const index = scenarios.indexOf(scenario);
  if (index < 0) throw new Error(`not a scenario: ${scenario.name}`);
  return (index + (tool === 'vite' ? 0 : 1)) % 2 ? 'tsrs' : 'typescript';
}

/** A module that reads a field of the viewer definition, which nothing imports. */
const VIEWER_READER = (read: string) =>
  `import { startQuery } from '../graphql';\nimport { viewer } from '../queries';\n\nexport const read = () => startQuery(viewer).${read};\n`;

const DETAIL_ONLY: StepOptions = { only: ['src/pages/DetailPage.tsx'] };

const PRIO = `import type { Todo } from '../graphql';\n\nexport function Prio({ todo }: { todo: Todo }) {\n  return <b>{todo.priority}</b>;\n}\n`;
const withPrio = (root: string) =>
  write(
    root,
    'src/todos/TodoRow.tsx',
    read(root, 'src/todos/TodoRow.tsx')
      .replace('import { TodoMeta }', "import { Prio } from './Prio';\nimport { TodoMeta }")
      .replace('<TodoMeta todo={todo} />', '<TodoMeta todo={todo} /><Prio todo={todo} />'),
  );

export const scenarios: Scenario[] = [
  {
    name: 'a leaf three components down reads another field',
    steps: [
      ['Avatar also reads user.email', (root) => write(root, 'src/users/avatar/Avatar.tsx', AVATAR('user.email'))],
    ],
  },
  {
    name: 'a file deleted and restored',
    steps: [
      ['users/avatar/Avatar.tsx is deleted', (root) => remove(root, 'src/users/avatar/Avatar.tsx')],
      ['it is written back as it was', (root) => write(root, 'src/users/avatar/Avatar.tsx', AVATAR('""'))],
    ],
  },
  {
    name: 'an import saved before its file exists',
    steps: [
      ['TodoRow imports and renders ./Prio, which does not exist yet', withPrio],
      ['todos/Prio.tsx is created (reads todo.priority)', (root) => write(root, 'src/todos/Prio.tsx', PRIO)],
    ],
  },
  {
    name: 'a file created before its import',
    steps: [
      ['todos/Prio.tsx is created; nothing imports it', (root) => write(root, 'src/todos/Prio.tsx', PRIO)],
      ['TodoRow imports and renders it', withPrio],
    ],
  },
  {
    name: 'a directory that appears',
    steps: [
      [
        'TodoRow imports ./prio/Prio, in a directory that does not exist',
        (root) =>
          write(
            root,
            'src/todos/TodoRow.tsx',
            read(root, 'src/todos/TodoRow.tsx')
              .replace('import { TodoMeta }', "import { Prio } from './prio/Prio';\nimport { TodoMeta }")
              .replace('<TodoMeta todo={todo} />', '<TodoMeta todo={todo} /><Prio todo={todo} />'),
          ),
      ],
      [
        'the directory appears with the module',
        (root) => write(root, 'src/todos/prio/Prio.tsx', PRIO.replace("'../graphql'", "'../../graphql'")),
      ],
    ],
  },
  {
    name: 'an index file that appears',
    steps: [
      [
        'TodoRow imports ./prio (a directory without an index)',
        (root) => {
          write(root, 'src/todos/prio/Prio.tsx', PRIO.replace("'../graphql'", "'../../graphql'"));
          write(
            root,
            'src/todos/TodoRow.tsx',
            read(root, 'src/todos/TodoRow.tsx')
              .replace('import { TodoMeta }', "import { Prio } from './prio';\nimport { TodoMeta }")
              .replace('<TodoMeta todo={todo} />', '<TodoMeta todo={todo} /><Prio todo={todo} />'),
          );
        },
      ],
      ['prio/index.ts appears', (root) => write(root, 'src/todos/prio/index.ts', "export { Prio } from './Prio';\n")],
    ],
  },
  {
    name: 'a declaration file that appears next to a script',
    steps: [
      [
        'a helper in plain JavaScript that Avatar calls with the user',
        (root) => {
          write(root, 'src/users/avatar/label.js', 'export function label(user) {\n  return user.name;\n}\n');
          write(
            root,
            'src/users/avatar/Avatar.tsx',
            AVATAR('label(user)').replace(
              'import type { User }',
              "import { label } from './label';\nimport type { User }",
            ),
          );
        },
      ],
      [
        'label.d.ts appears: the helper reads the fields of a type',
        (root) =>
          write(
            root,
            'src/users/avatar/label.d.ts',
            "import type { User } from '../../graphql';\nexport function label(user: Pick<User, 'bio'>): string;\n",
          ),
      ],
    ],
  },
  {
    name: 'a file that comes first in the resolution order',
    steps: [
      ['TodoRow imports ./Prio, which is Prio.tsx', withPrio],
      [
        'Prio.tsx exists; then Prio.ts appears and reads todo.due',
        (root) => {
          write(root, 'src/todos/Prio.tsx', PRIO);
        },
      ],
      [
        'Prio.ts appears (it comes before .tsx) and reads todo.due',
        (root) =>
          write(
            root,
            'src/todos/Prio.ts',
            "import type { Todo } from '../graphql';\n\nexport function Prio({ todo }: { todo: Todo }) {\n  return todo.due;\n}\n",
          ),
      ],
    ],
  },
  {
    // The watchers poll every 100 ms (watching.ts): the two saves, 3 or 8 ms apart, mostly land
    // in one poll round, and the watcher reports one change, of the second text; now and then
    // a round falls between them, and it reports two, the first of which can start a compile
    // of the first text. Either way what is served must end as the second. A failure says how
    // many changes the watcher reported, so which of the two it was.
    name: 'two saves a few milliseconds apart',
    steps: Array.from(
      { length: 4 },
      (_, n) =>
        [
          `Avatar reads user.email, then ${n % 2 ? 'user.handle' : 'user.bio'} ${n % 2 ? 3 : 8} ms later`,
          async (root: string) => {
            write(root, 'src/users/avatar/Avatar.tsx', AVATAR('user.email'));
            await new Promise((resolve) => setTimeout(resolve, n % 2 ? 3 : 8));
            write(root, 'src/users/avatar/Avatar.tsx', AVATAR(n % 2 ? 'user.handle' : 'user.bio ?? ""'));
          },
        ] as const,
    ),
  },
  {
    name: 'a syntax error, then fixed with one more read',
    steps: [
      [
        'TodoRow.tsx is saved with a syntax error',
        (root) => replace(root, 'src/todos/TodoRow.tsx', '{ todo }: { todo: Todo })', '{ todo }: { todo: Todo }'),
      ],
      [
        'fixed, and it reads todo.priority',
        (root) =>
          write(
            root,
            'src/todos/TodoRow.tsx',
            read(root, 'src/todos/TodoRow.tsx')
              .replace('{ todo }: { todo: Todo }', '{ todo }: { todo: Todo })')
              .replace('<li>{todo.text}', '<li>{todo.text}{todo.priority}'),
          ),
      ],
    ],
  },
  {
    name: 'a schema field removed and put back',
    steps: [
      ['Avatar reads user.bio', (root) => write(root, 'src/users/avatar/Avatar.tsx', AVATAR('user.bio ?? ""'))],
      ['schema: User.bio removed', (root) => replace(root, 'schema.graphql', '  bio: String\n', '')],
      [
        'schema: User.bio back',
        (root) => replace(root, 'schema.graphql', '  handle: String!\n', '  handle: String!\n  bio: String\n'),
      ],
    ],
  },
  {
    name: 'a diagnostic caused in another module',
    steps: [
      [
        'Avatar takes a required size used as a field argument; its callers do not pass it',
        (root) =>
          write(
            root,
            'src/users/avatar/Avatar.tsx',
            'import type { User } from \'../../graphql\';\n\nexport function Avatar({ user, size }: { user: User; size: number }) {\n  return <img src={user.avatar({ size })} alt="" />;\n}\n',
          ),
      ],
      [
        'the size gets a default again',
        (root) =>
          write(
            root,
            'src/users/avatar/Avatar.tsx',
            'import type { User } from \'../../graphql\';\n\nexport function Avatar({ user, size = 24 }: { user: User; size?: number }) {\n  return <img src={user.avatar({ size })} alt="" />;\n}\n',
          ),
      ],
    ],
  },
  {
    // A component takes keys of its own from its module alone (see `canTakeKeys`); the site's query takes them.
    name: 'a site that starts passing keys of its own',
    steps: [
      [
        'Avatar takes its size as a prop, read as the field argument',
        (root) =>
          write(
            root,
            'src/users/avatar/Avatar.tsx',
            "import { AVATAR } from '../../constants';\nimport type { User } from '../../graphql';\n\nexport function Avatar({ user, size = AVATAR }: { user: User; size?: number }) {\n  return <img src={user.avatar({ size })} alt=\"\" />;\n}\n",
          ),
      ],
      [
        'ViewerMail, which rendered no Avatar, renders two of the viewer with two sizes',
        (root) =>
          write(
            root,
            'src/viewer/ViewerMail.tsx',
            "import { useViewer } from '../hooks/useViewer';\nimport { Avatar } from '../users/avatar/Avatar';\n\nexport function ViewerMail() {\n  const viewer = useViewer();\n  return <i><Avatar user={viewer} size={24} /><Avatar user={viewer} size={96} />{viewer.email}</i>;\n}\n",
          ),
      ],
      [
        'and one again',
        (root) =>
          replace(
            root,
            'src/viewer/ViewerMail.tsx',
            '<Avatar user={viewer} size={24} /><Avatar user={viewer} size={96} />',
            '<Avatar user={viewer} />',
          ),
      ],
    ],
  },
  {
    // A call that runs every implementation its receiver's type admits (see `ModuleDependencies.names`).
    name: 'a subclass the caller does not import starts overriding the method it calls',
    bodies: true,
    steps: [
      [
        'a class, and a module calling its method on each todo of a query',
        (root) => {
          write(
            root,
            'src/render/Renderer.ts',
            "import type { Todo } from '../graphql';\n\nexport class Renderer {\n  line(todo: Todo): unknown {\n    return todo.text;\n  }\n}\n",
          );
          write(
            root,
            'src/render/lines.ts',
            "import { startQuery } from '../graphql';\nimport type { Renderer } from './Renderer';\n\nexport function lines(renderer: Renderer) {\n  return startQuery().todos({ limit: 2 }).map((todo) => renderer.line(todo));\n}\n",
          );
          write(
            root,
            'src/render/Plain.ts',
            "import { Renderer } from './Renderer';\n\nexport class Plain extends Renderer {}\n",
          );
          // What the dev server serves is what the entry reaches: lines.ts, not Plain.ts.
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './render/lines';",
          );
        },
      ],
      [
        'Plain overrides line, reading the note',
        (root) =>
          write(
            root,
            'src/render/Plain.ts',
            "import type { Todo } from '../graphql';\nimport { Renderer } from './Renderer';\n\nexport class Plain extends Renderer {\n  line(todo: Todo): unknown {\n    return todo.note;\n  }\n}\n",
          ),
      ],
      [
        'and no longer',
        (root) =>
          write(
            root,
            'src/render/Plain.ts',
            "import { Renderer } from './Renderer';\n\nexport class Plain extends Renderer {}\n",
          ),
      ],
    ],
  },
  {
    // An app operation leaves out what modules only tests import read (see `Compiler.appLinker`):
    // which modules those are, their importers say.
    name: 'a module of the app starts importing a test module, and stops',
    steps: [
      [
        'a definition the entry starts, and a test reading the note of its data',
        (root) => {
          write(
            root,
            'src/todos/first.ts',
            "import { defineQuery, startQuery } from '../graphql';\n\nexport const first = defineQuery((query) => query.todos({ limit: 2 }));\n\nexport function texts() {\n  return startQuery(first, undefined).map((todo) => todo.text);\n}\n",
          );
          write(
            root,
            'src/todos/first.test.ts',
            "import { connect } from '../graphql';\nimport { first } from './first';\n\nconst api = connect({ url: '/graphql' });\n\nexport async function notes() {\n  return (await api.fetch(first)).map((todo) => todo.note);\n}\n",
          );
          write(root, 'src/todos/notes.ts', 'export const all = 0;\n');
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './todos/first';\nimport './todos/notes';",
          );
        },
      ],
      [
        'notes.ts imports the test',
        (root) =>
          write(root, 'src/todos/notes.ts', "import { notes } from './first.test';\n\nexport const all = notes;\n"),
      ],
      ['and no longer', (root) => write(root, 'src/todos/notes.ts', 'export const all = 0;\n')],
    ],
  },
  {
    // The keys every call of a function passes for a key its result reads (see `Compiler.keysPassed`): any module that can name it.
    name: 'a caller in another module starts passing a second key to a keyed helper',
    bodies: true,
    steps: [
      [
        'a helper making a reader of the key its callers give, a list calling it with text, another caller',
        (root) => {
          write(
            root,
            'src/keyed/cell.ts',
            "import type { Todo } from '../graphql';\n\nexport const by = <K extends keyof Todo>(key: K) => (todo: Todo) => String(todo[key]);\n",
          );
          write(
            root,
            'src/keyed/list.ts',
            "import { startQuery } from '../graphql';\nimport { by } from './cell';\n\nexport function texts() {\n  return startQuery().todos({ limit: 2 }).map((todo) => by('text')(todo));\n}\n",
          );
          write(root, 'src/keyed/other.ts', "import { by } from './cell';\n\nexport const first = by('text');\n");
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './keyed/list';",
          );
        },
      ],
      ['the other caller passes note', (root) => replace(root, 'src/keyed/other.ts', "by('text')", "by('note')")],
      ['and text again', (root) => replace(root, 'src/keyed/other.ts', "by('note')", "by('text')")],
      // What the other caller passes depends on a module neither the helper nor the list imports.
      [
        'the other caller passes a key a fourth module declares, text',
        (root) => {
          write(root, 'src/keyed/key.ts', "export const key = 'text' as const;\n");
          write(
            root,
            'src/keyed/other.ts',
            "import { by } from './cell';\nimport { key } from './key';\n\nexport const first = by(key);\n",
          );
        },
      ],
      [
        'the fourth module changes the key to note',
        (root) => write(root, 'src/keyed/key.ts', "export const key = 'note' as const;\n"),
      ],
      ['and back to text', (root) => write(root, 'src/keyed/key.ts', "export const key = 'text' as const;\n")],
    ],
  },
  {
    // The helper's error comes from a caller its module was never told of: webpack and Rspack
    // build the helper again only when a file it depends on changes (`SessionResult.watchesEveryFile`).
    name: 'a new module starts passing a keyed helper a field that takes arguments',
    steps: [
      [
        'a helper reading the key its callers give of a user, and a module calling it with name',
        (root) => {
          write(
            root,
            'src/keyed/field.ts',
            "import type { User } from '../graphql';\n\nexport const field = <K extends keyof User>(key: K) => (user: User) => user[key];\n",
          );
          write(
            root,
            'src/keyed/names.ts',
            "import { startQuery } from '../graphql';\nimport { field } from './field';\n\nexport const name = () => field('name')(startQuery().viewer);\n",
          );
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './keyed/names';",
          );
        },
      ],
      [
        'a new module the entry imports passes avatar',
        (root) => {
          write(
            root,
            'src/keyed/avatars.ts',
            "import { startQuery } from '../graphql';\nimport { field } from './field';\n\nexport const avatar = () => field('avatar')(startQuery().viewer);\n",
          );
          replace(
            root,
            'src/main.tsx',
            "import './keyed/names';",
            "import './keyed/names';\nimport './keyed/avatars';",
          );
        },
      ],
      ['it passes the handle', (root) => replace(root, 'src/keyed/avatars.ts', "field('avatar')", "field('handle')")],
    ],
  },
  {
    // A keyed helper with no caller reads every field its key can name, the user's avatar too, which takes arguments:
    // while its one caller imports a copy of its module, the build fails. Rollup's watch mode then hands the next build
    // the cache of the last one that succeeded, in which the caller's text is what it is again after: the caller is
    // compiled again because the build that failed compiled it (its operation spread the copy's fragment).
    name: 'a build fails in between: the one caller of a keyed helper imports a copy of its module, then the helper again',
    steps: [
      [
        'a helper reading the key its callers give of a user, imported by the entry, and one module calling it with name',
        (root) => {
          write(
            root,
            'src/keyedcopy/field.ts',
            "import type { User } from '../graphql';\n\nexport const field = <K extends keyof User>(key: K) => (user: User) => user[key];\n",
          );
          write(
            root,
            'src/keyedcopy/names.ts',
            "import { startQuery } from '../graphql';\nimport { field } from './field';\n\nexport const name = () => field('name')(startQuery().viewer);\n",
          );
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './keyedcopy/field';\nimport './keyedcopy/names';",
          );
        },
      ],
      [
        'the caller imports a copy of the helper: the helper has no caller, an error',
        (root) => {
          write(root, 'src/keyedcopy/fieldCopy.ts', read(root, 'src/keyedcopy/field.ts'));
          replace(root, 'src/keyedcopy/names.ts', "from './field'", "from './fieldCopy'");
        },
      ],
      [
        'and the helper again, the copy deleted: the text the caller had before the error',
        (root) => {
          replace(root, 'src/keyedcopy/names.ts', "from './fieldCopy'", "from './field'");
          remove(root, 'src/keyedcopy/fieldCopy.ts');
        },
      ],
    ],
  },
  {
    // A module's name is told apart from the modules of its file name (see `ModuleDependencies.baseNames`): a file of
    // that name in another directory renames TodoRow's fragment, and the documents of the pages spreading it, though
    // no file they depend on changes; when it goes, the names are as before.
    name: 'a file of the same name as the module of a fragment comes in another directory, then goes',
    steps: [
      [
        'src/extra/TodoRow.tsx, reading nothing',
        (root) => write(root, 'src/extra/TodoRow.tsx', 'export const TodoRow = () => null;\n'),
      ],
      ['it goes', (root) => remove(root, 'src/extra/TodoRow.tsx')],
      [
        'src/extra/todorow.ts, the same name in other case, reading a todo',
        (root) =>
          write(
            root,
            'src/extra/todorow.ts',
            "import type { Todo } from '../graphql';\n\nexport const label = (todo: Todo) => todo.text;\n",
          ),
      ],
      ['and it goes', (root) => remove(root, 'src/extra/todorow.ts')],
    ],
  },
  {
    // Only the operations snapshot shows a page the dev server never loads (see `SnapshotTracker.updateSteps`):
    // its fragment's module, then a key another caller of its keyed helper takes from a fourth module.
    name: 'a page the dev server never loads: its fragment changes, then a key a fourth module declares',
    tools: ['vite'],
    steps: [
      [
        'a page nothing imports, spreading a badge and calling a keyed helper another module also calls',
        (root) => {
          write(
            root,
            'src/away/Badge.tsx',
            "import type { Todo } from '../graphql';\n\nexport function Badge({ todo }: { todo: Todo }) {\n  return <i>{todo.text}</i>;\n}\n",
          );
          write(
            root,
            'src/away/cell.ts',
            "import type { Todo } from '../graphql';\n\nexport const by = <K extends keyof Todo>(key: K) => (todo: Todo) => String(todo[key]);\n",
          );
          write(
            root,
            'src/away/AwayPage.tsx',
            "import { startQuery } from '../graphql';\nimport { Badge } from './Badge';\nimport { by } from './cell';\n\nexport function AwayPage() {\n  return <ul>{startQuery().todos({ limit: 3 }).map((todo) => <li key={todo.id}><Badge todo={todo} />{by('text')(todo)}</li>)}</ul>;\n}\n",
          );
          write(root, 'src/away/key.ts', "export const key = 'text' as const;\n");
          write(
            root,
            'src/away/other.ts',
            "import { by } from './cell';\nimport { key } from './key';\n\nexport const first = by(key);\n",
          );
        },
      ],
      [
        'the badge also reads the priority',
        (root) => replace(root, 'src/away/Badge.tsx', '{todo.text}', '{todo.text}{todo.priority}'),
      ],
      [
        'the fourth module changes the key to note',
        (root) => write(root, 'src/away/key.ts', "export const key = 'note' as const;\n"),
      ],
      ['and back to text', (root) => write(root, 'src/away/key.ts', "export const key = 'text' as const;\n")],
    ],
  },
  {
    // A class only test files make is no candidate for a call by type (see `ModuleAnalysis.implementationsOf`) until a
    // module of the app imports it: that module imports neither the view nor the class's module.
    name: 'a module of the app starts importing a test module whose class a view calls by type',
    steps: [
      [
        'a class, a view calling it through a class-typed parameter, a test subclass reading the note, another module',
        (root) => {
          write(
            root,
            'src/cells/cell.ts',
            "import type { Todo } from '../graphql';\n\nexport class Cell {\n  render(todo: Todo): unknown {\n    return todo.text;\n  }\n}\n",
          );
          write(
            root,
            'src/cells/view.ts',
            "import { startQuery, type Todo } from '../graphql';\nimport { Cell } from './cell';\n\nfunction show(cell: Cell, todo: Todo) {\n  return cell.render(todo);\n}\n\nexport function view() {\n  return show(new Cell(), startQuery().todos({ limit: 2 })[0]!);\n}\n",
          );
          write(
            root,
            'src/cells/note.test.ts',
            "import type { Todo } from '../graphql';\nimport { Cell } from './cell';\n\nexport class NoteCell extends Cell {\n  override render(todo: Todo): unknown {\n    return todo.note;\n  }\n}\n",
          );
          write(root, 'src/cells/extra.ts', 'export const extra = 0;\n');
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './cells/view';",
          );
        },
      ],
      [
        'the other module makes the test subclass',
        (root) =>
          write(
            root,
            'src/cells/extra.ts',
            "import { NoteCell } from './note.test';\n\nexport const extra = new NoteCell();\n",
          ),
      ],
      ['and no longer', (root) => write(root, 'src/cells/extra.ts', 'export const extra = 0;\n')],
    ],
  },
  {
    // Where what a function returns may be changed out of sight (see `Compiler.returnedUse`): at any call of it.
    name: 'a caller in another module starts changing the list a function returns',
    bodies: true,
    steps: [
      [
        'a function returning a list of columns, a table calling each, another caller counting them',
        (root) => {
          write(
            root,
            'src/returned/columns.ts',
            "import type { Todo } from '../graphql';\n\nconst shown = [(todo: Todo) => todo.text];\n\nexport function columns() {\n  return shown;\n}\n",
          );
          write(
            root,
            'src/returned/table.ts',
            "import { startQuery } from '../graphql';\nimport { columns } from './columns';\n\nexport function cells() {\n  const todo = startQuery().todos({ limit: 2 })[0]!;\n  return columns().map((column) => column(todo)).join();\n}\n",
          );
          write(
            root,
            'src/returned/extra.ts',
            "import { columns } from './columns';\n\nexport const count = () => columns().length;\n",
          );
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './returned/table';",
          );
        },
      ],
      [
        'the other caller pushes a column reading the note',
        (root) =>
          write(
            root,
            'src/returned/extra.ts',
            "import type { Todo } from '../graphql';\nimport { columns } from './columns';\n\nexport function addNote() {\n  columns().push((todo: Todo) => String(todo.note));\n}\n",
          ),
      ],
      [
        'and counts them again',
        (root) =>
          write(
            root,
            'src/returned/extra.ts',
            "import { columns } from './columns';\n\nexport const count = () => columns().length;\n",
          ),
      ],
    ],
  },
  {
    // What the project writes onto an object (see `ModuleAnalysis.writtenMembers`), also by a built-in and under a name it is
    // given (indexed under the built-ins that make it, `Compiler.filesSpelling`): a module that starts to.
    name: 'a module the caller does not import starts defining a member of the object it calls: by a name it is given, then render',
    bodies: true,
    steps: [
      [
        'an instance of a class, an object with another render, a view calling the method, a module keeping the instance',
        (root) => {
          write(
            root,
            'src/proto/renderers.ts',
            "import type { Todo } from '../graphql';\n\nexport class Base {\n  readonly kind = 'base';\n  render(todo: Todo): unknown {\n    return todo.text;\n  }\n}\nexport const noted = {\n  render(todo: Todo): unknown {\n    return todo.note;\n  },\n};\nexport const shared = new Base();\n",
          );
          write(
            root,
            'src/proto/view.ts',
            "import { startQuery } from '../graphql';\nimport { shared } from './renderers';\n\nexport function view() {\n  return shared.render(startQuery().todos({ limit: 2 })[0]!);\n}\n",
          );
          write(root, 'src/proto/patch.ts', "import { shared } from './renderers';\n\nexport const kept = shared;\n");
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './proto/view';",
          );
        },
      ],
      [
        'the module defines a member of a name it is given on any Base, reading the status',
        (root) =>
          write(
            root,
            'src/proto/patch.ts',
            "import type { Todo } from '../graphql';\nimport type { Base } from './renderers';\n\nexport function patch(r: Base, name: string) {\n  Object.defineProperty(r, name, { value: (todo: Todo) => todo.status });\n}\n",
          ),
      ],
      [
        'and keeps it only',
        (root) =>
          write(root, 'src/proto/patch.ts', "import { shared } from './renderers';\n\nexport const kept = shared;\n"),
      ],
      [
        'the module defines render on the instance, reading the status',
        (root) =>
          write(
            root,
            'src/proto/patch.ts',
            "import type { Todo } from '../graphql';\nimport { shared } from './renderers';\n\nObject.defineProperty(shared, 'render', { value: (todo: Todo) => todo.status });\n",
          ),
      ],
      [
        'and keeps it only again',
        (root) =>
          write(root, 'src/proto/patch.ts', "import { shared } from './renderers';\n\nexport const kept = shared;\n"),
      ],
    ],
  },
  {
    // A function kept in another module's singleton, which a third module fills in. (A Map exported and read
    // in another module is not followed: TACTIQL1007 at the call, in every build.)
    name: 'a module the caller does not import starts filling in the singleton it calls through',
    bodies: true,
    steps: [
      [
        'a singleton holding a renderer, a row calling it, a module reading it',
        (root) => {
          write(
            root,
            'src/kept/table.ts',
            "import type { Todo } from '../graphql';\n\nexport const kept: { show: (todo: Todo) => unknown } = { show: (todo: Todo) => todo.text };\n",
          );
          write(
            root,
            'src/kept/row.ts',
            "import { startQuery } from '../graphql';\nimport { kept } from './table';\n\nexport function row() {\n  return kept.show(startQuery().todos({ limit: 2 })[0]!);\n}\n",
          );
          write(root, 'src/kept/register.ts', "import { kept } from './table';\n\nexport const shown = kept;\n");
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './kept/row';",
          );
        },
      ],
      [
        'the module sets a renderer reading the note',
        (root) =>
          write(
            root,
            'src/kept/register.ts',
            "import type { Todo } from '../graphql';\nimport { kept } from './table';\n\nkept.show = (todo: Todo) => todo.note;\n",
          ),
      ],
      [
        'and reads it again',
        (root) =>
          write(root, 'src/kept/register.ts', "import { kept } from './table';\n\nexport const shown = kept;\n"),
      ],
    ],
  },
  {
    // What a function returns, asked of its module (see `ModuleAnalysis.returnedValues`).
    name: 'a factory in another module changes what the function it returns reads',
    bodies: true,
    steps: [
      [
        'a factory of a label function, and a module calling what it makes',
        (root) => {
          write(
            root,
            'src/factory/make.ts',
            "import type { Todo } from '../graphql';\n\nexport function makeLabel() {\n  return (todo: Todo) => todo.text;\n}\n",
          );
          write(
            root,
            'src/factory/label.ts',
            "import { startQuery } from '../graphql';\nimport { makeLabel } from './make';\n\nexport function label() {\n  return makeLabel()(startQuery().todos({ limit: 2 })[0]!);\n}\n",
          );
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './factory/label';",
          );
        },
      ],
      [
        'the factory makes one reading the note',
        (root) => replace(root, 'src/factory/make.ts', 'todo.text', 'todo.note'),
      ],
      ['and the text again', (root) => replace(root, 'src/factory/make.ts', 'todo.note', 'todo.text')],
    ],
  },
  {
    // A prototype set in a module the caller never imports (`membersNamed('__proto__')`), to an object a third
    // module declares: a new file that sets it, and a change of the object where it is declared.
    name: 'a new module sets the prototype of the object a view calls, to an object a third module declares, which changes',
    steps: [
      [
        'a class, an instance of it, a view calling its method, an object with another render elsewhere',
        (root) => {
          write(
            root,
            'src/protoset/base.ts',
            "import type { Todo } from '../graphql';\n\nexport class Base {\n  readonly kind = 'base';\n  render(todo: Todo): unknown {\n    return todo.text;\n  }\n}\nexport const shared = new Base();\n",
          );
          write(
            root,
            'src/protoset/noted.ts',
            "import type { Todo } from '../graphql';\n\nexport const noted = {\n  render(todo: Todo): unknown {\n    return todo.note;\n  },\n};\n",
          );
          write(
            root,
            'src/protoset/view.ts',
            "import { startQuery } from '../graphql';\nimport { shared } from './base';\n\nexport function view() {\n  return shared.render(startQuery().todos({ limit: 2 })[0]!);\n}\n",
          );
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './protoset/view';",
          );
        },
      ],
      [
        'a new module sets the prototype of the instance to the object',
        (root) =>
          write(
            root,
            'src/protoset/patch.ts',
            "import { shared } from './base';\nimport { noted } from './noted';\n\nObject.setPrototypeOf(shared, noted);\n",
          ),
      ],
      [
        'the object reads the priority instead',
        (root) => replace(root, 'src/protoset/noted.ts', 'todo.note', 'todo.priority'),
      ],
      [
        'the module sets it with Reflect',
        (root) => replace(root, 'src/protoset/patch.ts', 'Object.setPrototypeOf', 'Reflect.setPrototypeOf'),
      ],
      [
        'and keeps the instance only',
        (root) =>
          write(root, 'src/protoset/patch.ts', "import { shared } from './base';\n\nexport const kept = shared;\n"),
      ],
      [
        'the module sets the prototype again',
        (root) =>
          write(
            root,
            'src/protoset/patch.ts',
            "import { shared } from './base';\nimport { noted } from './noted';\n\nObject.setPrototypeOf(shared, noted);\n",
          ),
      ],
      [
        'and keeps the instance only again',
        (root) =>
          write(root, 'src/protoset/patch.ts', "import { shared } from './base';\n\nexport const kept = shared;\n"),
      ],
    ],
  },
  {
    // An exported const Map, followed while nothing changes it (see `Compiler.mapUse`): any module that can name it.
    name: 'a module the caller does not import starts setting an entry of an exported Map it calls through',
    bodies: true,
    steps: [
      [
        'a Map of renderers, a row calling one, a module reading its size',
        (root) => {
          write(
            root,
            'src/maps/table.ts',
            "import type { Todo } from '../graphql';\n\nconst text = (todo: Todo) => todo.text;\nexport const renderers = new Map<string, (todo: Todo) => unknown>([['row', text]]);\n",
          );
          write(
            root,
            'src/maps/row.ts',
            "import { startQuery } from '../graphql';\nimport { renderers } from './table';\n\nexport function row() {\n  return renderers.get('row')!(startQuery().todos({ limit: 2 })[0]!);\n}\n",
          );
          write(
            root,
            'src/maps/register.ts',
            "import { renderers } from './table';\n\nexport const size = renderers.size;\n",
          );
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './maps/row';",
          );
        },
      ],
      [
        'the module sets the entry to a renderer reading the note',
        (root) =>
          write(
            root,
            'src/maps/register.ts',
            "import type { Todo } from '../graphql';\nimport { renderers } from './table';\n\nrenderers.set('row', (todo: Todo) => todo.note);\n",
          ),
      ],
      [
        'and reads its size again',
        (root) =>
          write(
            root,
            'src/maps/register.ts',
            "import { renderers } from './table';\n\nexport const size = renderers.size;\n",
          ),
      ],
    ],
  },
  {
    // An exported const Map a view iterates (see `ModuleAnalysis` on `map.values()`): every function it holds, while
    // nothing changes it (`Compiler.mapUse`, asked of every module that can name it).
    name: 'a module the caller does not import starts setting an entry of an exported Map a view iterates',
    bodies: true,
    steps: [
      [
        'a Map of two renderers, a view calling each, a module reading its size',
        (root) => {
          write(
            root,
            'src/mapeach/table.ts',
            "import type { Todo } from '../graphql';\n\nconst text = (todo: Todo) => todo.text;\nconst done = (todo: Todo) => String(todo.done);\nexport const renderers = new Map<string, (todo: Todo) => unknown>([['text', text], ['done', done]]);\n",
          );
          write(
            root,
            'src/mapeach/each.ts',
            "import { startQuery } from '../graphql';\nimport { renderers } from './table';\n\nexport function each() {\n  const todo = startQuery().todos({ limit: 2 })[0]!;\n  const out: unknown[] = [];\n  for (const render of renderers.values()) out.push(render(todo));\n  return out;\n}\n",
          );
          write(
            root,
            'src/mapeach/register.ts',
            "import { renderers } from './table';\n\nexport const size = renderers.size;\n",
          );
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './mapeach/each';",
          );
        },
      ],
      [
        'the module adds a renderer reading the note',
        (root) =>
          write(
            root,
            'src/mapeach/register.ts',
            "import type { Todo } from '../graphql';\nimport { renderers } from './table';\n\nrenderers.set('note', (todo: Todo) => todo.note);\n",
          ),
      ],
      [
        'and reads its size again',
        (root) =>
          write(
            root,
            'src/mapeach/register.ts',
            "import { renderers } from './table';\n\nexport const size = renderers.size;\n",
          ),
      ],
    ],
  },
  {
    // A method replaced on the prototype of a class given to a helper (see `ModuleAnalysis.writtenMembers`): the
    // helper's module imports the class from a third; the view imports neither. The module is there from the start, so
    // only the member names the view looked up (`ModuleDependencies.names`) tell that its edit starts the write.
    name: 'a module the caller does not import starts replacing a method through a helper given the class',
    bodies: true,
    steps: [
      [
        'a class and an instance of it, a view calling its method, a module calling a helper with the class that only names it',
        (root) => {
          write(
            root,
            'src/protohelp/patch.ts',
            "import type { Todo } from '../graphql';\nimport { Card } from './card';\n\nfunction replaceShow(C: typeof Card) {\n  return C.name;\n}\nreplaceShow(Card);\n",
          );
          write(
            root,
            'src/protohelp/card.ts',
            "import type { Todo } from '../graphql';\n\nexport class Card {\n  show(todo: Todo): unknown {\n    return todo.text;\n  }\n}\nexport const card = new Card();\n",
          );
          write(
            root,
            'src/protohelp/view.ts',
            "import { startQuery } from '../graphql';\nimport { card } from './card';\n\nexport function view() {\n  return card.show(startQuery().todos({ limit: 2 })[0]!);\n}\n",
          );
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './protohelp/view';",
          );
        },
      ],
      [
        'the helper replaces the method on the class it is given: it reads the note',
        (root) =>
          replace(
            root,
            'src/protohelp/patch.ts',
            '  return C.name;',
            '  C.prototype.show = (todo: Todo) => todo.note;',
          ),
      ],
      [
        'the replacement reads the priority instead',
        (root) => replace(root, 'src/protohelp/patch.ts', 'todo.note', 'todo.priority'),
      ],
      [
        'and the helper names the class only',
        (root) =>
          replace(
            root,
            'src/protohelp/patch.ts',
            '  C.prototype.show = (todo: Todo) => todo.priority;',
            '  return C.name;',
          ),
      ],
    ],
  },
  {
    name: 'a type alias in another module',
    bodies: true,
    steps: [
      [
        'a module reads rows through RowFields from types.ts',
        (root) => {
          write(
            root,
            'src/todos/Plain.tsx',
            "import type { RowFields } from '../types';\nimport { startQuery } from '../graphql';\n\nfunction text(row: RowFields) {\n  return row.text;\n}\n\nexport function Plain() {\n  return <p>{startQuery().todos({ limit: 1 }).map((todo) => text(todo)).join()}</p>;\n}\n",
          );
          // What the dev server serves is what the entry reaches.
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './todos/Plain';",
          );
        },
      ],
      [
        'RowFields picks status too',
        (root) => replace(root, 'src/types.ts', "'id' | 'text'", "'id' | 'text' | 'status'"),
      ],
    ],
  },
  // V-3: the config.
  {
    name: 'the config changes while it runs',
    steps: [
      [
        'keyFields: false',
        (root) => replace(root, 'tactiql.config.ts', '  backend:', '  keyFields: false,\n  backend:'),
      ],
      [
        "mutationResults: 'shared'",
        (root) => replace(root, 'tactiql.config.ts', '  keyFields: false,\n', "  mutationResults: 'shared',\n"),
      ],
      ['back as it was', (root) => replace(root, 'tactiql.config.ts', "  mutationResults: 'shared',\n", '')],
    ],
  },
  {
    name: 'a module the config imports changes',
    steps: [
      [
        'the config takes keyFields from config/keys.ts',
        (root) => {
          write(root, 'config/keys.ts', "export const keyFields: string[] | false = ['id'];\n");
          replace(
            root,
            'tactiql.config.ts',
            "import { defineConfig } from '@tactiql/compiler';",
            "import { defineConfig } from '@tactiql/compiler';\nimport { keyFields } from './config/keys.ts';",
          );
          replace(root, 'tactiql.config.ts', '  backend:', '  keyFields,\n  backend:');
        },
        { same: true },
      ],
      [
        'config/keys.ts: keyFields false',
        (root) => write(root, 'config/keys.ts', 'export const keyFields: string[] | false = false;\n'),
      ],
    ],
  },
  {
    name: 'a config that does not load, then does',
    steps: [
      [
        'keyFields: false',
        (root) => replace(root, 'tactiql.config.ts', '  backend:', '  keyFields: false,\n  backend:'),
      ],
      [
        'a syntax error in the config: the last one stays',
        (root) => replace(root, 'tactiql.config.ts', 'keyFields: false,', 'keyFields: false,,,'),
        { keepsLast: true },
      ],
      ['fixed, with keyFields back', (root) => replace(root, 'tactiql.config.ts', '  keyFields: false,,,\n', '')],
    ],
  },
  // V-5: the tsconfig it extends.
  {
    name: 'paths in the tsconfig the project extends',
    tools: ['vite', 'esbuild', 'webpack'],
    steps: [
      [
        'the base maps @w/* to widgets/g0, and List0 imports @w/W0',
        (root) => {
          replace(
            root,
            'tsconfig.base.json',
            '"noEmit": true,',
            '"noEmit": true,\n    "paths": { "@w/*": ["./src/widgets/g0/*"] },',
          );
          replace(root, 'src/lists/List0.tsx', "from '../widgets/g0/W0'", "from '@w/W0'");
          write(
            root,
            'src/widgets/alt/W0.tsx',
            "import type { Todo } from '../../graphql';\n\nexport function W0({ todo }: { todo: Todo }) {\n  return <span>{todo.archived ? 'a' : todo.due}</span>;\n}\n",
          );
        },
      ],
      [
        'the base maps @w/* to widgets/alt instead',
        (root) => replace(root, 'tsconfig.base.json', './src/widgets/g0/*', './src/widgets/alt/*'),
      ],
    ],
  },
  {
    name: 'include in the tsconfig the project extends: a module enters and leaves',
    steps: [
      [
        'include moves to the base',
        (root) => {
          write(root, 'tsconfig.json', JSON.stringify({ extends: './tsconfig.base.json' }, null, 2) + '\n');
          replace(root, 'tsconfig.base.json', '  "compilerOptions"', '  "include": ["src"],\n  "compilerOptions"');
          write(
            root,
            'extra/Tag.tsx',
            "import { startQuery } from '../src/graphql';\nimport { todoById } from '../src/queries';\n\nexport function Tag() {\n  return <i>{startQuery(todoById, 't1')?.tags.join()}</i>;\n}\n",
          );
        },
        { same: true },
      ],
      [
        'the base includes extra/ (Tag reads the definition)',
        (root) => replace(root, 'tsconfig.base.json', '"include": ["src"]', '"include": ["src", "extra"]'),
      ],
      [
        'and no longer: Tag leaves the project, its file stays',
        (root) => replace(root, 'tsconfig.base.json', '"include": ["src", "extra"]', '"include": ["src"]'),
      ],
    ],
  },
  {
    name: 'a base tsconfig in node_modules',
    steps: [
      [
        'the project extends @acme/tsconfig/base.json',
        (root) => {
          write(
            root,
            'node_modules/@acme/tsconfig/package.json',
            JSON.stringify({ name: '@acme/tsconfig', version: '1.0.0' }) + '\n',
          );
          write(root, 'node_modules/@acme/tsconfig/base.json', read(root, 'tsconfig.base.json'));
          write(
            root,
            'tsconfig.json',
            JSON.stringify({ extends: '@acme/tsconfig/base.json', include: ['src'] }, null, 2) + '\n',
          );
        },
        { same: true },
      ],
      [
        'List0 imports W0 as @w/W0, which nothing maps yet',
        (root) => replace(root, 'src/lists/List0.tsx', "from '../widgets/g0/W0'", "from '@w/W0'"),
      ],
      [
        'the base in node_modules maps @w/* (from the project directory)',
        (root) =>
          replace(
            root,
            'node_modules/@acme/tsconfig/base.json',
            '"noEmit": true,',
            '"noEmit": true,\n    "paths": { "@w/*": ["${configDir}/src/widgets/g0/*"] },',
          ),
      ],
    ],
  },
  // V-1: a package that appears.
  {
    name: 'a package that appears in node_modules',
    steps: [
      [
        'Avatar labels the user with acme-label, which is not installed',
        (root) =>
          write(
            root,
            'src/users/avatar/Avatar.tsx',
            AVATAR('label(user)').replace(
              'import type { User }',
              "import { label } from 'acme-label';\nimport type { User }",
            ),
          ),
      ],
      [
        'acme-label is installed: its label takes a Pick<User, "bio">',
        (root) => {
          write(
            root,
            'node_modules/acme-label/package.json',
            JSON.stringify({
              name: 'acme-label',
              version: '1.0.0',
              type: 'module',
              main: 'index.js',
              types: 'index.d.ts',
            }) + '\n',
          );
          write(
            root,
            'node_modules/acme-label/index.js',
            'export function label(user) {\n  return user.bio ?? "";\n}\n',
          );
          write(
            root,
            'node_modules/acme-label/index.d.ts',
            "import type { User } from '../../src/graphql';\n\nexport declare function label(user: Pick<User, 'bio'>): string;\n",
          );
        },
      ],
    ],
  },
  // V-4: an import in other case (on a case-insensitive volume) is TACTIQL1260 in the module
  // that writes it. Elsewhere a cold build names TodoRow's fragment after the spelling the
  // program met first (todorow_TodoRow_todo), so only DetailPage is compared until it is fixed.
  {
    name: 'an import that names a file in other case',
    steps: [
      [
        'DetailPage imports ../todos/todorow (the file is TodoRow.tsx)',
        (root) => replace(root, 'src/pages/DetailPage.tsx', "'../todos/TodoRow'", "'../todos/todorow'"),
        DETAIL_ONLY,
      ],
      [
        'TodoRow reads todo.due',
        (root) => replace(root, 'src/todos/TodoRow.tsx', '<li>{todo.text}', '<li>{todo.text}{todo.due}'),
        DETAIL_ONLY,
      ],
      [
        'the import is written as on disk',
        (root) => replace(root, 'src/pages/DetailPage.tsx', "'../todos/todorow'", "'../todos/TodoRow'"),
      ],
    ],
  }, // AH-3: what a session keeps across edits (what each module's queries select, for what
  // mutation results select with \`mutationResults: 'shared'\`), and what it keys on.
  {
    name: 'a mutation result follows what a query in another module selects',
    bodies: true,
    steps: [
      [
        'DetailPage reads todo.due instead of todo.note: AddTodo selects due too',
        (root) => replace(root, 'src/pages/DetailPage.tsx', '{todo.note}', '{todo.due}'),
      ],
      [
        'and back: no query selects due, so AddTodo does not either',
        (root) => replace(root, 'src/pages/DetailPage.tsx', '{todo.due}', '{todo.note}'),
      ],
      [
        'Avatar reads user.email: AddTodo selects it on the author',
        (root) => write(root, 'src/users/avatar/Avatar.tsx', AVATAR('user.email')),
      ],
    ],
  },
  {
    name: 'a type changes but no document does',
    steps: [
      [
        'a module reads rows through RowFields from types.ts',
        (root) => {
          write(
            root,
            'src/todos/Plain.tsx',
            "import type { RowFields } from '../types';\nimport { startQuery } from '../graphql';\n\nfunction text(row: RowFields) {\n  return row.text;\n}\n\nexport function Plain() {\n  return <p>{startQuery().todos({ limit: 1 }).map((todo) => text(todo)).join()}</p>;\n}\n",
          );
          // What the dev server serves is what the entry reaches.
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './todos/Plain';",
          );
        },
      ],
      [
        'RowFields names its fields in another order',
        (root) => replace(root, 'src/types.ts', "'id' | 'text'", "'text' | 'id'"),
        { same: true },
      ],
      [
        'RowFields names note too, which the function does not read',
        (root) => replace(root, 'src/types.ts', "'text' | 'id'", "'text' | 'id' | 'note'"),
        { same: true },
      ],
      [
        'constants.ts: a constant nothing reads',
        (root) => write(root, 'src/constants.ts', `${read(root, 'src/constants.ts')}export const UNUSED = 'x';\n`),
        { same: true },
      ],
    ],
  },
  {
    name: 'a constant in another module changes which overload resolves',
    bodies: true,
    steps: [
      [
        'DetailPage shows the todo with describe(todo, LONG): LONG is false',
        (root) => {
          write(root, 'src/flags.ts', 'export const LONG = false;\n');
          write(
            root,
            'src/todos/describe.js',
            'export function describe(todo, long) {\n  return long ? `${todo.text} ${todo.due}` : todo.text;\n}\n',
          );
          write(
            root,
            'src/todos/describe.d.ts',
            "import type { Todo } from '../graphql';\n\nexport function describe(todo: Pick<Todo, 'text'>, long: false): string;\nexport function describe(todo: Pick<Todo, 'text' | 'due'>, long: true): string;\n",
          );
          write(
            root,
            'src/pages/DetailPage.tsx',
            read(root, 'src/pages/DetailPage.tsx')
              .replace(
                'import { TodoRow }',
                "import { LONG } from '../flags';\nimport { describe } from '../todos/describe';\nimport { TodoRow }",
              )
              .replace('{todo.note}', '{todo.note}{describe(todo, LONG)}'),
          );
        },
      ],
      [
        'flags.ts: LONG is true, so the overload that takes due resolves',
        (root) => write(root, 'src/flags.ts', 'export const LONG = true;\n'),
      ],
      ['and false again', (root) => write(root, 'src/flags.ts', 'export const LONG = false;\n')],
    ],
  },
  {
    name: 'the function a fragment is named after is renamed',
    bodies: true,
    steps: [
      [
        'Avatar is written as Picture, exported as Avatar',
        (root) =>
          write(
            root,
            'src/users/avatar/Avatar.tsx',
            AVATAR('user.email').replace('export function Avatar(', 'function Picture(') +
              'export { Picture as Avatar };\n',
          ),
      ],
      [
        'Picture is renamed Portrait',
        (root) =>
          write(
            root,
            'src/users/avatar/Avatar.tsx',
            read(root, 'src/users/avatar/Avatar.tsx').replaceAll('Picture', 'Portrait'),
          ),
      ],
      [
        'TodoMeta is renamed Meta, its importer follows',
        (root) => {
          write(
            root,
            'src/todos/meta/TodoMeta.tsx',
            read(root, 'src/todos/meta/TodoMeta.tsx').replace('export function TodoMeta(', 'export function Meta('),
          );
          write(
            root,
            'src/todos/TodoRow.tsx',
            read(root, 'src/todos/TodoRow.tsx').replace('import { TodoMeta }', 'import { Meta as TodoMeta }'),
          );
        },
      ],
    ],
  },
  {
    name: 'a file outside include becomes a module of the project through an import, and stops',
    steps: [
      [
        'extra/Prio.tsx is written: nothing imports it, include names src only',
        (root) => write(root, 'extra/Prio.tsx', PRIO.replace("'../graphql'", "'../src/graphql'")),
        { same: true },
      ],
      [
        'TodoRow imports and renders it',
        (root) =>
          write(
            root,
            'src/todos/TodoRow.tsx',
            read(root, 'src/todos/TodoRow.tsx')
              .replace('import { TodoMeta }', "import { Prio } from '../../extra/Prio';\nimport { TodoMeta }")
              .replace('<TodoMeta todo={todo} />', '<TodoMeta todo={todo} /><Prio todo={todo} />'),
          ),
      ],
      [
        'Prio reads todo.due as well',
        (root) => replace(root, 'extra/Prio.tsx', '{todo.priority}', '{todo.priority}{todo.due}'),
      ],
      [
        'TodoRow no longer imports it',
        (root) =>
          write(
            root,
            'src/todos/TodoRow.tsx',
            read(root, 'src/todos/TodoRow.tsx')
              .replace("import { Prio } from '../../extra/Prio';\n", '')
              .replace('<Prio todo={todo} />', ''),
          ),
      ],
    ],
  },
  {
    name: 'two modules saved between two compiles',
    steps: [
      [
        'AuthorBadge reads user.handle and Avatar user.bio, 2 ms apart',
        async (root) => {
          replace(root, 'src/users/AuthorBadge.tsx', '{user.name}', '{user.name}{user.handle}');
          await new Promise((resolve) => setTimeout(resolve, 2));
          write(root, 'src/users/avatar/Avatar.tsx', AVATAR('user.bio ?? ""'));
        },
      ],
      [
        'constants.ts and Avatar in one save each, without a pause',
        (root) => {
          replace(root, 'src/constants.ts', 'AVATAR = 24', 'AVATAR = 32');
          write(root, 'src/users/avatar/Avatar.tsx', AVATAR('user.email'));
        },
      ],
    ],
  },
  {
    // A module the watcher never reported (written as Rollup adds src again after a build): the session
    // finds it at the next build, whatever starts it, and a module whose output it changes is compiled
    // again although its own text is the one the tool has (Rollup's cache).
    name: 'a module the watcher never reported, found at the next build',
    steps: [
      [
        'viewer/ViewerBio.ts reads the bio of the viewer definition; nothing imports it, and the watcher does not report it',
        (root) => write(root, 'src/viewer/ViewerBio.ts', VIEWER_READER('bio')),
        { unreported: ['src/viewer/ViewerBio.ts'] },
      ],
      [
        'queries.ts, which defines the viewer query, is saved again unchanged',
        (root) => touch([join(root, 'src/queries.ts')]),
      ],
      [
        'viewer/ViewerSince.ts reads the avatar the same way, unreported too',
        (root) => write(root, 'src/viewer/ViewerSince.ts', VIEWER_READER('avatar({ size: 8 })')),
        { unreported: ['src/viewer/ViewerSince.ts'] },
      ],
      [
        "AuthorBadge, a todo's author, reads user.handle too",
        (root) => replace(root, 'src/users/AuthorBadge.tsx', '{user.name}', '{user.name}{user.handle}'),
      ],
    ],
  },
  {
    // Rollup unwatches a module a build no longer bundles, and its watcher then ignores the path inside the
    // directories it watches: a module that leaves the bundle and then starts reading a definition must still be
    // seen (the Rollup plugin keeps naming it: it was a dependency of the module that imported it).
    name: 'a module leaves the bundle, then starts reading a definition',
    steps: [
      [
        'viewer/ViewerBio.ts exports a constant; main imports it',
        (root) => {
          write(root, 'src/viewer/ViewerBio.ts', 'export const bio = true;\n');
          replace(
            root,
            'src/main.tsx',
            "import { App } from './App';",
            "import { App } from './App';\nimport './viewer/ViewerBio';",
          );
        },
        { same: true },
      ],
      [
        'main no longer imports it; it stays in the project',
        (root) => replace(root, 'src/main.tsx', "\nimport './viewer/ViewerBio';", ''),
        { same: true },
      ],
      [
        'it reads the bio of the viewer definition',
        (root) => write(root, 'src/viewer/ViewerBio.ts', VIEWER_READER('bio')),
      ],
      [
        'and the avatar instead',
        (root) => write(root, 'src/viewer/ViewerBio.ts', VIEWER_READER('avatar({ size: 8 })')),
      ],
    ],
  },
  {
    name: 'a document changes through a project reference',
    steps: [
      [
        'the project references shared/, whose show() takes { text }; DetailPage calls it',
        (root) => {
          write(
            root,
            'shared/tsconfig.json',
            JSON.stringify(
              {
                extends: '../tsconfig.base.json',
                compilerOptions: { composite: true, noEmit: false, emitDeclarationOnly: true, outDir: 'dist' },
                include: ['*.ts'],
              },
              null,
              2,
            ) + '\n',
          );
          write(
            root,
            'shared/show.ts',
            'export function show(todo: { text: string }): string {\n  return todo.text;\n}\n',
          );
          write(
            root,
            'tsconfig.json',
            JSON.stringify(
              { extends: './tsconfig.base.json', include: ['src'], references: [{ path: './shared' }] },
              null,
              2,
            ) + '\n',
          );
          write(
            root,
            'src/pages/DetailPage.tsx',
            read(root, 'src/pages/DetailPage.tsx')
              .replace('import { TodoRow }', "import { show } from '../../shared/show';\nimport { TodoRow }")
              .replace('{todo.note}', '{todo.note}{show(todo)}'),
          );
        },
      ],
      [
        'shared/show.ts takes and reads due too',
        (root) =>
          write(
            root,
            'shared/show.ts',
            'export function show(todo: { text: string; due?: string | null }): string {\n  return todo.text + (todo.due ?? "");\n}\n',
          ),
      ],
    ],
  },
];
