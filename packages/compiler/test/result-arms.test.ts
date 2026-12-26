/**
 * A function whose arms return the results of two mutations with different object types
 * (`on ? closeIssue() : reopenIssue()`, here `addTodo` and `saveTodo`): no GraphQL type covers
 * both, so each type has a consumer fragment of its own, named with its type, and each
 * mutation selects what the callers read of its arm. One mutation twice, or two of one type,
 * keep one fragment.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');

const ARMS = `import { startMutation } from './graphql';
export function Toggle(props: { on: boolean }) {
  const mutation = startMutation();
  const toggle = (on: boolean) => (on ? mutation.addTodo({ text: 'x' }) : mutation.saveTodo({ input: { id: '1', text: 'x' } }));
  const save = async () => {
    const result = await toggle(props.on);
    return result.__typename === 'Todo' ? result.done : result.todo?.text;
  };
  return <button onClick={() => void save()}>{props.on ? 'add' : 'save'}</button>;
}
export function Fire(props: { on: boolean }) {
  const mutation = startMutation();
  const fire = (on: boolean) => {
    if (on) return mutation.addTodo({ text: 'x' });
    return mutation.saveTodo({ input: { id: '1', text: 'x' } });
  };
  return <button onClick={() => fire(props.on)}>fire</button>;
}
export function Same(props: { on: boolean }) {
  const mutation = startMutation();
  const same = (on: boolean) => (on ? mutation.addTodo({ text: 'x' }) : mutation.updateTodo({ input: { id: '1', text: 'x' } }));
  return <button onClick={async () => console.log((await same(props.on))?.text)}>same</button>;
}
`;

describe.each<BackendName>(['typescript', 'tsrs'])(
  'the arms of a function that return two mutations on %s',
  (backend) => {
    const roots: string[] = [];
    afterAll(() => {
      for (const root of roots) rmSync(root, { recursive: true, force: true });
    });

    it(
      'compile: each type its own fragment, each mutation what the callers read of it',
      async () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-arms-')));
        roots.push(root);
        copyFileSync(join(fixture, 'schema.graphql'), join(root, 'schema.graphql'));
        copyFileSync(join(fixture, 'tsconfig.json'), join(root, 'tsconfig.json'));
        mkdirSync(join(root, 'src'), { recursive: true });
        copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
        writeFileSync(join(root, 'src', 'arms.tsx'), ARMS);
        const config = resolveConfig({ root, schema: 'schema.graphql', backend });
        const compiler = await Compiler.create(config);
        try {
          compiler.writeSchemaModule();
          compiler.update({ created: [config.output] });
          const result = compiler.check();
          expect(result.diagnostics.map((each) => `${each.code}: ${each.message}`)).toEqual([]);
          const mutations = result.operations.filter((each) => each.kind === 'mutation');
          const document = (name: string) =>
            mutations.find((each) => each.name === name)?.document.replace(/\s+/g, ' ');
          expect(mutations.map((each) => each.name).sort()).toEqual([
            'arms_fire_addTodoMutation',
            'arms_fire_saveTodoMutation',
            'arms_same_addTodoMutation',
            'arms_same_updateTodoMutation',
            'arms_toggle_addTodoMutation',
            'arms_toggle_saveTodoMutation',
          ]);
          // What `save` reads of each arm: `done` of the todo addTodo returns, `todo.text` of saveTodo's payload.
          expect(document('arms_toggle_addTodoMutation')).toMatch(/addTodo\(text: "x"\) \{ __typename done id \}/);
          expect(document('arms_toggle_saveTodoMutation')).toMatch(
            /saveTodo\(input: \{id: "1", text: "x"\}\) \{ __typename todo \{ __typename id text \} \}/,
          );
          // Two mutations of one type: one fragment, as before (`text` in each).
          expect(document('arms_same_addTodoMutation')).toContain('text');
          expect(document('arms_same_updateTodoMutation')).toContain('text');
        } finally {
          compiler.close();
        }
      },
      compileLimit(5),
    );
  },
);
