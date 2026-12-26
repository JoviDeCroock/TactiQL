/**
 * What a query selects on the objects of a type, wherever it holds one (`selectionsOn`): what a mutation's result has to
 * carry for a list with `stableUnder` to stay as it is, and what `tactiql print` says a result leaves out.
 */
import { expect, it } from 'vitest';
import { SchemaModel } from '../src/index.ts';
import { selectionsOn } from '../src/link/query-places.ts';

const schema = SchemaModel.fromSDL(`
type Query { recent(first: Int!): [Todo!]! mine: Page! theirs: Page! board: Board! todo(id: ID!): Todo }
type Page { items: [Todo!]! }
type Board { items: [Todo!]! mine: Page! }
type Todo { id: ID! title: String! status: String! assignee: Assignee owner: Owner target: Target place: Place parent: Todo }
union Assignee = User | Team
interface Owner { name: String! }
union Target = User | Place
type User implements Owner { id: ID! name: String! }
type Team implements Owner { id: ID! name: String! }
type Place { x: Int! }
`);
const keys = (type: string) => (schema.field(type, 'id') ? ['id'] : []);
const on = (selection: string) => selectionsOn(schema, `query Q { ${selection} }`, 'Todo', keys);

it('has the fields of each selection of a field, whichever comes first', () => {
  for (const [first, second] of [
    // One list with two sets of arguments.
    ['a: recent(first: 1)', 'b: recent(first: 2)'],
    // One field name on two objects, of one type and of two.
    ['mine { items', 'theirs { items'],
    ['mine { items', 'board { items'],
  ]) {
    const selections = [`${first} { id title }`, `${second} { id status }`].map((each) =>
      each.includes('{ items') ? `${each} }` : each,
    );
    expect(on(selections.join(' ')), first).toEqual(['status', 'title']);
    expect(on(selections.reverse().join(' ')), second).toEqual(['status', 'title']);
  }
});

it('has the fields of an object below one of its own type', () => {
  expect(on('todo(id: 1) { id parent { id title parent { id status } } }')).toEqual(['parent', 'status', 'title']);
});

it('takes a union or an interface as a link where each object it can be has key fields', () => {
  const name = '... on User { id name }';
  expect(on(`todo(id: 1) { assignee { ${name} } owner { ${name} } }`)).toEqual(['assignee', 'owner']);
  expect(on(`todo(id: 1) { target { ${name} } place { x } }`)).toEqual(['place{}', 'target{}']);
});
