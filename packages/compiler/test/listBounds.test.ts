/**
 * How many objects a field can be fetched for (list-bounds.ts): the lists on the way to it, what limits each, and the
 * product, on documents written here against a small schema.
 */
import { describe, expect, it } from 'vitest';
import { boundLine, listBounds, SchemaModel } from '../src/index.ts';

const schema = SchemaModel.fromSDL(`
  type Query {
    todos(limit: Int, offset: Int): [Todo!]!
    todoPages(first: Int, after: String, last: Int): TodoConnection!
    search(first: String): [Result!]!
    users(take: Int, skip: Int): [User!]!
  }
  type Todo { id: ID! text: String! comments(first: Int, last: Int): [Comment!]! tags: [String!]! author: User }
  type Comment { id: ID! body: String! }
  type User { id: ID! name: String! todos(limit: Int!): [Todo!]! }
  type TodoConnection { edges: [TodoEdge!]! nodes: [Todo!]! }
  type TodoEdge { node: Todo! }
  union Result = Todo | User
`);

const bound = (document: string, path: string[]) => listBounds(schema, { kind: 'query', document })(path);
const short = (document: string, path: string[]) => {
  const found = bound(document, path);
  return (
    found && {
      steps: found.steps.map(
        (step) =>
          `${step.label} ${step.by}${step.limit === undefined ? '' : ` ${step.limit}`}${step.variable === undefined ? '' : ` $${step.variable}`}`,
      ),
      atMost: found.atMost,
    }
  );
};

describe('the bound of a field of an operation', () => {
  it('multiplies the limits of the lists on the way, outermost first, each with its label as the snapshot writes it', () => {
    const document = 'query Q { todos(limit: 50) { id comments(first: 5) { id body } } }';
    expect(bound(document, ['todos', 'comments', 'body'])).toEqual({
      steps: [
        { path: ['todos'], field: 'todos', label: 'todos(limit: 50)', limit: 50, by: 'argument' },
        { path: ['todos', 'comments'], field: 'comments', label: 'comments(first: 5)', limit: 5, by: 'argument' },
      ],
      atMost: 250,
    });
    // The list field itself is a step of its own path.
    expect(short(document, ['todos', 'comments'])).toEqual({
      steps: ['todos(limit: 50) argument 50', 'comments(first: 5) argument 5'],
      atMost: 250,
    });
    expect(short(document, ['todos'])).toEqual({ steps: ['todos(limit: 50) argument 50'], atMost: 50 });
  });

  it('takes a connection’s page size from the object its edges or nodes are in', () => {
    expect(
      short('query Q { todoPages(first: 10) { edges { node { text } } } }', ['todoPages', 'edges', 'node', 'text']),
    ).toEqual({ steps: ['todoPages(first: 10).edges argument 10'], atMost: 10 });
    expect(
      short('query Q { todoPages(first: 10) { nodes { comments(first: 3) { body } } } }', [
        'todoPages',
        'nodes',
        'comments',
        'body',
      ]),
    ).toEqual({ steps: ['todoPages(first: 10).nodes argument 10', 'comments(first: 3) argument 3'], atMost: 30 });
    // A connection without first or last: unbounded, whatever else it is given.
    expect(
      short('query Q { todoPages(after: "x") { edges { node { text } } } }', ['todoPages', 'edges', 'node', 'text']),
    ).toEqual({ steps: ['todoPages(after: "x").edges unbounded'], atMost: undefined });
  });

  it('counts first, last, limit and take as written; with first and last, the larger', () => {
    expect(
      short('query Q { todos(limit: 2) { comments(first: 5, last: 20) { body } } }', ['todos', 'comments', 'body'])
        ?.atMost,
    ).toBe(40);
    expect(short('query Q { users(take: 4, skip: 8) { name } }', ['users', 'name'])).toEqual({
      steps: ['users(take: 4, skip: 8) argument 4'],
      atMost: 4,
    });
    expect(
      short('query Q { todoPages(last: 7) { edges { node { id } } } }', ['todoPages', 'edges', 'node', 'id'])?.atMost,
    ).toBe(7);
  });

  it('says a list limited by a variable (which one), or by nothing, has no number, and gives no product under it', () => {
    expect(
      short('query Q($n: Int) { todos(limit: $n) { comments(first: 5) { body } } }', ['todos', 'comments', 'body']),
    ).toEqual({ steps: ['todos(limit: $n) variable $n', 'comments(first: 5) argument 5'], atMost: undefined });
    expect(short('query Q { todos(offset: 10) { text } }', ['todos', 'text'])).toEqual({
      steps: ['todos(offset: 10) unbounded'],
      atMost: undefined,
    });
    expect(short('query Q { todos { text } }', ['todos', 'text'])).toEqual({
      steps: ['todos unbounded'],
      atMost: undefined,
    });
    // A list of scalars is a list too.
    expect(short('query Q { todos(limit: 3) { tags } }', ['todos', 'tags'])).toEqual({
      steps: ['todos(limit: 3) argument 3', 'tags unbounded'],
      atMost: undefined,
    });
    // An argument called `first` that is no Int limits nothing.
    expect(short('query Q { search(first: "a") { ... on Todo { text } } }', ['search', 'text'])).toEqual({
      steps: ['search(first: "a") unbounded'],
      atMost: undefined,
    });
  });

  it('follows aliases, fragments and inline fragments to the field', () => {
    const document = `query Q { t: todos(limit: 3) { ...F } search(first: "x") { ... on User { todos(limit: 2) { id } } } }
      fragment F on Todo { author { todos(limit: 4) { comments(first: 2) { body } } } }`;
    expect(short(document, ['t', 'author', 'todos', 'comments', 'body'])).toEqual({
      steps: ['todos(limit: 3) argument 3', 'todos(limit: 4) argument 4', 'comments(first: 2) argument 2'],
      atMost: 24,
    });
    expect(short(document, ['search', 'todos', 'id'])).toEqual({
      steps: ['search(first: "x") unbounded', 'todos(limit: 2) argument 2'],
      atMost: undefined,
    });
  });

  it('gives nothing for a path under no list, or one the document does not select', () => {
    expect(bound('query Q { todos(limit: 3) { author { name } } }', ['todos', 'nope'])).toBeUndefined();
    expect(bound('query Q { todoPages(first: 1) { edges { node { id } } } }', ['todoPages'])).toBeUndefined();
  });
});

describe('a bound in words, as why and a hover say it', () => {
  const line = (document: string, path: string[]) => boundLine(bound(document, path)!);
  it('says up to how many of each list, each under the one before, and at most how many where two or more numbers multiply', () => {
    expect(line('query Q { todos(limit: 50) { comments(first: 5) { body } } }', ['todos', 'comments', 'body'])).toBe(
      'up to 50 todos · up to 5 comments each · at most 250',
    );
    // One list: its number is the whole of it.
    expect(line('query Q { todos(limit: 50) { text } }', ['todos', 'text'])).toBe('up to 50 todos');
    // A connection's list, named with its object.
    expect(
      line('query Q { todoPages(first: 10) { edges { node { text } } } }', ['todoPages', 'edges', 'node', 'text']),
    ).toBe('up to 10 todoPages.edges');
  });

  it('says unbounded for a list without a limit argument and the variable that sets one, with no at most', () => {
    expect(line('query Q { todos { comments(first: 5) { body } } }', ['todos', 'comments', 'body'])).toBe(
      'unbounded todos · up to 5 comments each',
    );
    expect(
      line('query Q($n: Int) { todos(limit: $n) { comments(first: 5) { body } } }', ['todos', 'comments', 'body']),
    ).toBe('up to $n todos · up to 5 comments each');
  });
});
