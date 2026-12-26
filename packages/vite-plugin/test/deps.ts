/**
 * The project the dependency tests of every build tool share (`deps-fixture`): modules
 * whose compiled output depends on files they never name in a read. A constant a key
 * is, an interface a helper takes, a `Pick<>` alias, a re-exported constant argument, a
 * union of field names narrowed by a condition: the type checker consults another file,
 * and the document changes when only that file does. And modules that appear in the
 * project or leave it, which only the tsconfig says are part of it.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookUntil } from '../../../vitest.shared.ts';

const here = dirname(fileURLToPath(import.meta.url));
/** Inside the package, so the project resolves the runtime, `@urql/core` and `graphql`. */
export const scratch = join(here, '.scratch', `deps-${process.pid}`);

export type Operation = 'viewer' | 'provider' | 'todos';

/** A copy of the project at `name`, with React linked from the runtime's dependencies. */
export function depsProject(name: string): string {
  const root = join(scratch, name);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  cpSync(join(here, 'deps-fixture'), root, { recursive: true });
  const runtime = join(here, '..', '..', 'runtime', 'node_modules');
  mkdirSync(join(root, 'node_modules', '@types'), { recursive: true });
  for (const dependency of ['react', 'react-dom', '@types/react']) {
    if (existsSync(join(runtime, dependency)))
      symlinkSync(join(runtime, dependency), join(root, 'node_modules', dependency), 'dir');
  }
  return root;
}

/** The documents of the three operations in the documents a client sent. */
export function documentsSent(sent: readonly string[]): Record<Operation, string> {
  const documents = { viewer: '', provider: '', todos: '' };
  for (const document of sent) {
    for (const [operation, text] of Object.entries(documentsIn(document)))
      if (text) documents[operation as Operation] = text;
  }
  return documents;
}

/** The documents of the three operations in compiled or bundled code. */
export function documentsIn(code: string): Record<Operation, string> {
  const find = (pattern: RegExp) => pattern.exec(code)?.[0] ?? '';
  return {
    viewer: find(/query queries_viewerQuery[^"]*/),
    provider: find(/query provider_ViewerProviderQuery[^"]*/),
    todos: find(/query list_todoList_todosQuery[^"]*/),
  };
}

export interface Step {
  name: string;
  /** Changes the project. */
  apply(root: string): void;
  /** What the operation's document then has, and does not have. */
  operation: Operation;
  has?: RegExp;
  lacks?: RegExp;
  /** The document stays what it was: no output changes, nothing runs again. */
  same?: true;
}

function edit(file: string, from: string, to: string): (root: string) => void {
  return (root) => {
    const path = join(root, 'src', file);
    const text = readFileSync(path, 'utf8');
    if (!text.includes(from)) throw new Error(`${file} does not contain ${from}`);
    writeFileSync(path, text.replace(from, to));
  };
}

/** Edits of files that no read names, each changing one document. */
export const typeSteps: Step[] = [
  {
    name: 'the constant a definition reader uses as a key',
    apply: edit('selector.ts', "'name'", "'email'"),
    operation: 'viewer',
    has: /\bemail\b/,
  },
  {
    name: 'the constant a context reader uses as a key',
    apply: edit('field.ts', "'name'", "'handle'"),
    operation: 'provider',
    has: /\bhandle\b/,
  },
  {
    name: 'the interface a helper takes gains a member',
    apply: edit('shown.ts', 'name: string;', 'name: string;\n  handle: string;'),
    operation: 'viewer',
    has: /\bhandle\b/,
  },
  {
    name: 'a Pick<> alias in another module is widened',
    apply: edit('row.ts', "'id' | 'text'", "'id' | 'text' | 'done'"),
    operation: 'todos',
    has: /\bdone\b/,
  },
  {
    name: 'a re-exported constant argument changes',
    apply: edit('constants.ts', 'PAGE = 2', 'PAGE = 3'),
    operation: 'todos',
    has: /first: 3/,
  },
  {
    name: 'a union of field names narrowed by a condition is widened',
    apply: edit('mode.ts', "'note'", "'note' | 'due'"),
    operation: 'todos',
    has: /\bdue\b/,
  },
];

const definitionReader = `import type { Client } from '@urql/core';
import { connect } from './graphql';
import { viewer } from './queries';

export async function viewerAvatar(client: Client) {
  return (await connect(client).fetch(viewer))?.avatar;
}
`;

const contextReader = `import { useContext } from 'react';
import { Viewer } from './context';

export function Avatar() {
  return <img src={useContext(Viewer)?.avatar} />;
}
`;

/** Modules nothing imports appear in the project, are renamed, and leave it. */
export const membershipSteps: Step[] = [
  {
    name: 'a new module reads the definition',
    apply: (root) => writeFileSync(join(root, 'src', 'avatar.ts'), definitionReader),
    operation: 'viewer',
    has: /\bavatar\b/,
  },
  {
    name: 'a new module reads the context',
    apply: (root) => writeFileSync(join(root, 'src', 'avatar-context.tsx'), contextReader),
    operation: 'provider',
    has: /\bavatar\b/,
  },
  {
    name: 'the definition reader is renamed',
    apply: (root) => renameSync(join(root, 'src', 'avatar.ts'), join(root, 'src', 'avatar-renamed.ts')),
    operation: 'viewer',
    has: /\bavatar\b/,
    same: true,
  },
  {
    name: 'the definition reader leaves the project',
    apply: (root) => rmSync(join(root, 'src', 'avatar-renamed.ts')),
    operation: 'viewer',
    lacks: /\bavatar\b/,
  },
  {
    name: 'the context reader leaves the project',
    apply: (root) => rmSync(join(root, 'src', 'avatar-context.tsx')),
    operation: 'provider',
    lacks: /\bavatar\b/,
  },
];

/** Whether a document is what a step expects. */
export function holds(step: Step, documents: Record<Operation, string>): boolean {
  const document = documents[step.operation];
  return !!document && (!step.has || step.has.test(document)) && (!step.lacks || !step.lacks.test(document));
}

/** A failure message: the step and the document it found. */
export function describeFailure(step: Step, documents: Record<Operation, string>): string {
  return `after "${step.name}", ${step.operation} is: ${documents[step.operation] || '(missing)'}`;
}

/** Waits for a condition, a look every 50 ms; false once `timeout` ms and `timeout / 50` looks have passed (`lookUntil`). */
export async function eventually(condition: () => boolean | Promise<boolean>, timeout = 20_000): Promise<boolean> {
  return lookUntil(condition, (held) => held, { timeout, every: 50 });
}
