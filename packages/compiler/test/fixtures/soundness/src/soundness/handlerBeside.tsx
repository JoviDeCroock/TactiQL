import { Field, Form } from 'form-shell';
import { startQuery } from '../graphql';

// Said: a handler beside the values is not how the package reads them (its fields show them by name). Was: silent, with
// only what the handler reads selected.
export function Handler() {
  const todo = startQuery().todos()[0]!;
  return (
    <Form initialValues={todo} onSubmit={(values) => console.log(values.done)}>
      <Field name="text" />
    </Form>
  );
}
// A function returning what it shows is how the package reads them: followed, nothing said.
export function Rendered() {
  const todo = startQuery().todos()[0]!;
  return <Form initialValues={todo} onSubmit={() => {}} render={(values) => <p>{values.text}</p>} />;
}
