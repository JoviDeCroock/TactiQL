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

/** Suites whose tests share a server the first one to run starts, and leave it as they found it: they run in halves. */
const HALVES = /^on one server$/;

const testsOf = (suite: RunnerTestSuite): RunnerTask[] =>
  suite.tasks.flatMap((task) => (task.type === 'suite' ? testsOf(task) : [task]));

/**
 * The smallest things that can run apart, each a list of tasks: a test, a whole suite whose tests share
 * what its hooks make, or half of one that can do without the other half.
 */
function piecesOf(suite: RunnerTestSuite): RunnerTask[][] {
  return suite.tasks.flatMap((task) => {
    if (task.type !== 'suite') return [[task]];
    if (HALVES.test(task.name)) {
      const tests = testsOf(task);
      // Every other test: those that take as long as each other are next to each other.
      return [0, 1].map((half) => tests.filter((_, index) => index % 2 === half));
    }
    const { beforeAll, afterAll } = TestRunner.getSuiteHooks(task);
    return beforeAll.length || afterAll.length || WHOLE.test(task.name) ? [[task]] : piecesOf(task);
  });
}

function nameOf(task: RunnerTask, file: RunnerTestFile): string {
  const names = [task.name];
  for (let suite = task.suite; suite && suite !== (file as RunnerTestSuite); suite = suite.suite)
    names.unshift(suite.name);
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
      const pieces = new Map<string, RunnerTask[]>();
      for (const tasks of piecesOf(file)) {
        let name = nameOf(tasks[0]!, file);
        // Two tests may have one name.
        while (pieces.has(name)) name += ' (again)';
        pieces.set(name, tasks);
        for (const task of tasks) task.meta.piece = name;
      }
      const path = fileOf(file.filepath);
      const part = parts[path];
      if (!part) continue;
      const mine = new Set(partsOf([...pieces.keys()], part.of, timings[path])[part.part]!.items);
      for (const [name, tasks] of pieces) if (!mine.has(name)) tasks.forEach(skip);
      const close = (suite: RunnerTestSuite): void => {
        for (const task of suite.tasks) if (task.type === 'suite') close(task);
        // The hooks of a suite with nothing left to run do not run either.
        if (suite.tasks.every((task) => task.mode === 'skip' || task.mode === 'todo')) suite.mode = 'skip';
      };
      close(file);
    }
  }
}
