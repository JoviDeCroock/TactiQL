/**
 * Which types a query is asked again for (`typenames`) when some are errors: a mutation that returns an error changed
 * nothing, so an error type a query only has beside other members of a union or interface is left out.
 */
import { describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query {
  schedule: ScheduleOrError!
  failure: Failure!
  sync: Sync!
  report: Report!
  settings: Settings!
}
union ScheduleOrError = Schedule | PythonError | NotFoundError
type Schedule { id: ID! name: String! lastError: PythonError }
type PythonError { message: String! causes: [Cause!]! }
type NotFoundError { message: String! }
type Cause { text: String! }
type Settings { theme: String! }
type KeyedError { id: ID! message: String! origin: Origin! }
type Origin { text: String! }
union Failure = PythonError | NotFoundError
type Sync { id: ID! lastError: NotFoundError }
union Report = Settings | KeyedError
type Mutation { stop: ScheduleOrError! }
`;

describe.each(['tsrs', 'typescript'] as const)(
  'error types in the types a query is asked again for (%s)',
  (backend) => {
    it(
      'leaves out a keyless error beside other members, and what only it holds',
      async () => {
        const { operations } = await checkProject(
          SDL,
          {
            'App.tsx': `import { startMutation, startQuery } from './graphql';
export function Schedule() {
  const { schedule } = startQuery();
  if (schedule.__typename === 'PythonError') return <p>{schedule.message}{schedule.causes.map((cause) => cause.text)}</p>;
  return <p>{schedule.__typename === 'Schedule' ? schedule.name : schedule.message}</p>;
}
export function LastError() {
  const { schedule } = startQuery();
  return <p>{schedule.__typename === 'Schedule' ? schedule.lastError?.message : null}</p>;
}
export function Failure() {
  return <p>{startQuery().failure.message}</p>;
}
export function Sync() {
  return <p>{startQuery().sync.lastError?.message}</p>;
}
export function Report() {
  const { report } = startQuery();
  return <p>{report.__typename === 'Settings' ? report.theme : report.origin.text}</p>;
}
export function Stop() {
  const mutation = startMutation();
  return <button onClick={async () => void (await mutation.stop()).__typename} />;
}
`,
          },
          backend,
        );
        const types = Object.fromEntries(operations.map((operation) => [operation.name, operation.typenames]));
        expect(types).toMatchObject({
          App_ScheduleQuery: ['Schedule'],
          // The field of exactly that type is kept: the mutation may be what set it.
          App_LastErrorQuery: ['PythonError', 'Schedule'],
          App_FailureQuery: ['NotFoundError', 'PythonError'],
          App_SyncQuery: ['NotFoundError', 'Sync'],
          // An error with key fields is an object like any other, and so is what it holds: a mutation may change either.
          App_ReportQuery: ['KeyedError', 'Origin', 'Settings'],
          // What a mutation can return stays whole.
          App_Stop_stopMutation: ['NotFoundError', 'PythonError', 'Schedule'],
        });
      },
      compileLimit(3),
    );
  },
);
