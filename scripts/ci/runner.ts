import { inject, type RunnerTask, type RunnerTestFile, type RunnerTestSuite, TestRunner } from 'vitest';
import { partsOf, timings } from './plan.ts';
import { fileOf } from './file.ts';

declare module 'vitest' {
  interface TaskMeta {
    /** On each piece of a file: its name in timings.json. */
    piece?: string;
  }
}

/** Suites whose tests need each other, or a server the first of them starts. Other suites say so by a hook around all their tests. */
const WHOLE = /^next build (and next start|with Cache Components) /;

/** The smallest things that can run apart: a test, or a whole suite whose tests share what its hooks make. */
function piecesOf(suite: RunnerTestSuite): RunnerTask[] {
  return suite.tasks.flatMap((task) => {
    if (task.type !== 'suite') return [task];
    const { beforeAll, afterAll } = TestRunner.getSuiteHooks(task);
    return beforeAll.length || afterAll.length || WHOLE.test(task.name) ? [task] : piecesOf(task);
  });
}

function nameOf(task: RunnerTask, file: RunnerTestFile): string {
  const names = [task.name];
  for (let suite = task.suite; suite && suite !== (file as RunnerTestSuite); suite = suite.suite) names.unshift(suite.name);
  return names.join(' > ');
}

function skip(task: RunnerTask): void {
  task.mode = 'skip';
  if (task.type === 'suite') task.tasks.forEach(skip);
}

/** Runs the tests of the part of a file that this shard has. Vitest calls `onCollected` with every test of the file. */
export default class PartRunner extends TestRunner {
  onCollected(files: RunnerTestFile[]): void {
    const parts = inject('parts') ?? {};
    for (const file of files) {
      const pieces = new Map<string, RunnerTask>();
      for (const task of piecesOf(file)) {
        let name = nameOf(task, file);
        // Two tests may have one name.
        while (pieces.has(name)) name += ' (again)';
        pieces.set(name, task);
        task.meta.piece = name;
      }
      const path = fileOf(file.filepath);
      const part = parts[path];
      if (!part) continue;
      const mine = new Set(partsOf([...pieces.keys()], part.of, timings[path])[part.part]!.items);
      for (const [name, task] of pieces) if (!mine.has(name)) skip(task);
      const close = (suite: RunnerTestSuite): void => {
        for (const task of suite.tasks) if (task.type === 'suite') close(task);
        // The hooks of a suite with nothing left to run do not run either.
        if (suite.tasks.every((task) => task.mode === 'skip' || task.mode === 'todo')) suite.mode = 'skip';
      };
      close(file);
    }
  }
}
