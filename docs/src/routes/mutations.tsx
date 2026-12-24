import { Code, Guide } from '../reading';
import { metadata } from '../guides';

export function head() {
  return metadata('Mutations', 'Update an item, show it immediately and let the user retry a failed save.');
}

export function Component() {
  return <Guide path="mutations" intro="On a reading list, clicking “Mark finished” should update that book wherever it appears. Return the updated book from the mutation so TactiQL can match it by ID.">
    <p>This recipe uses a writable API with the fields below. The public Countries API in the installation guide is read-only. After adding fields to your own API, update its SDL and run <code>npx --no -- tactiql codegen</code>.</p>
    <Code file="schema.graphql · reading list API">{`type Query { books(limit: Int, offset: Int): [Book!]! }
type Book { id: ID!, title: String!, finished: Boolean! }
type Mutation { setFinished(id: ID!, finished: Boolean!): Book! }`}</Code>
    <h2>Save a change from a button</h2>
    <Code file="src/BookRow.tsx">{`import { startMutation, useAction, type Book } from './graphql';

export function BookRow({ book }: { book: Book }) {
  const mutation = startMutation();
  const finished = !book.finished;
  const [save, pending, error] = useAction(() =>
    mutation.setFinished(
      { id: book.id, finished },
      { optimistic: { id: book.id, finished } },
    ),
  );
  return <li>
    {book.title}{' '}
    <button disabled={pending} onClick={() => save()}>
      {pending ? 'Saving…' : book.finished ? 'Mark unread' : 'Mark finished'}
    </button>
    {error && <span role="alert">Could not save. Try again.</span>}
  </li>;
}`}</Code>
    <p><code>startMutation()</code> is called while rendering, like a hook. The click calls <code>setFinished</code>. Its first argument is sent to the API. The second gives TactiQL the ID and the new value to display while the request runs. A rejection takes the change back, shows the message, and enables the button for another attempt.</p>
    <h2>Render the rows from a query</h2>
    <Code file="src/ReadingList.tsx">{`import { BookRow } from './BookRow';
import { startQuery } from './graphql';

export function ReadingList() {
  const books = startQuery().books({ limit: 10 });
  return <ul>{books.map(book => <BookRow key={book.id} book={book} />)}</ul>;
}`}</Code>
    <p>For a mutation that returns a payload such as <code>{'{ book }'}</code>, nest the optimistic value under <code>book</code> too. The list of books is asked again after a successful edit, because the edit may have moved a book into or out of it. If it can’t, start the query with <code>{"startQuery({ stableUnder: ['finished'] })"}</code> and the list is left alone.</p>
  </Guide>;
}
