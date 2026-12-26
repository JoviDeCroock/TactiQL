/**
 * What a subscription's event selects, and says it cannot bring, of the objects without key fields queries read
 * (`Todo.place`): an event asks nothing again, so a field that is in neither keeps its old value on screen in silence.
 * What the screen then shows is held by `packages/runtime/test/event-values.test.ts`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { type BackendName, type LinkedOperation } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { todo(id: ID!): Todo user: User }
type Todo { id: ID! text: String! place: Place! price: Price spot: Spot area: Area tree: Tree labels: [Label!]! steps: [Step!]! }
type Place { x: Int! y: Int! city: City! }
type City { name: String! code: String! }
type Price { amount(currency: String!): Int! }
type Area { name: String! owner: User! }
type Tree { name: String! left: Tree }
union Spot = Shop | Stop
type Shop { name: String! }
type Stop { line: Int! }
type Step { text: String! by: User }
type Label { id: ID! name: String! }
type User { id: ID! name: String! home: Place }
type Subscription { todoMoved: Todo todoAdded: Todo todoKept: Todo userMoved: User }
`;

const screen = (reads: string, currency = '') => `import { startQuery } from './graphql';

export function Screen({ currency }: { currency: string }) {
  const todo = startQuery().todo({ id: '1' });
  void currency;${currency}
  return todo ? [${reads}].join() : null;
}
`;

const listen = (name: string, field: string, reads: string) => `import { startSubscription } from './graphql';

export function ${name}() {
  const event = startSubscription().${field}();
  return event ? [${reads}].join() : null;
}
`;

describe.each<BackendName>(['tsrs', 'typescript'])('the objects without key fields an event brings (%s)', (backend) => {
  const project = async (modules: Record<string, string>) => {
    const { operations } = await checkProject(SDL, modules, backend);
    const events = operations.filter((each) => each.kind === 'subscription') as LinkedOperation[];
    return Object.fromEntries(
      events.map((event) => [
        /_(\w+)Subscription/.exec(event.name)![1]!.replace(/^.*_/, ''),
        {
          document: event.document.replace(/\s+/g, ' ').replace(/^.*?\{ |__typename /g, ''),
          objects: event.entities?.Todo?.objects,
          unbrought: event.unbrought,
        },
      ]),
    );
  };
  let events: Awaited<ReturnType<typeof project>>;
  beforeAll(async () => {
    events = await project({
      'Screen.ts': screen(
        [
          'todo.text',
          'todo.place.x',
          'todo.place.city.name',
          'todo.price?.amount({ currency })',
          "todo.spot?.__typename === 'Shop' ? todo.spot.name : todo.spot?.line",
          'todo.area?.name',
          'todo.area?.owner.name',
          'todo.tree?.left?.name',
          'todo.labels.length',
          'todo.steps.map((step) => step.by?.name)',
        ].join(', '),
      ),
      // Reads none of them; one part of the place; and two of those it cannot write.
      'Moved.ts': listen('Moved', 'todoMoved', 'event.text'),
      'Added.ts': listen('Added', 'todoAdded', 'event.place.y'),
      'Kept.ts': listen('Kept', 'todoKept', 'event.labels.length, event.area?.name, event.steps.length'),
      'User.ts': listen('Home', 'userMoved', 'event.name, event.home?.x'),
    });
  }, compileLimit(4));

  it('selects all queries read of each, below it too, and says which it cannot carry', () => {
    // A price by a currency only the query knows, an area with a user in it and a tree of trees cannot be carried.
    const left = ['Todo.area', 'Todo.labels', 'Todo.price', 'Todo.steps', 'Todo.tree'];
    expect(events.todoMoved).toMatchObject({ objects: ['place', 'spot'], unbrought: left });
    expect(events.todoMoved!.document).toContain('place { city { name } x }');
    expect(events.todoMoved!.document).toMatch(/spot \{ \.\.\. on Shop \{ name \} \.\.\. on Stop \{ line \} \}/);
    expect(events.todoMoved!.document).not.toMatch(/area|price|tree|labels|code/);
    // The event's own read of one stays, with what the queries read beside it.
    expect(events.todoAdded).toMatchObject({ objects: ['place', 'spot'], unbrought: left });
    expect(events.todoAdded!.document).toContain('place { city { name } x y }');
    expect(events.todoKept).toMatchObject({ objects: ['place', 'spot'], unbrought: left });
  });

  it('adds nothing to an object no query reads there', () => {
    expect(events.userMoved!.document).toBe('userMoved { home { x } id name } } ');
    expect(events.userMoved!.unbrought).toBeUndefined();
  });
});
