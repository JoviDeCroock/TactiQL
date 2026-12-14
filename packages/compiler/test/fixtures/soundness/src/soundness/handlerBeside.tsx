import { Field, Form } from 'form-shell';
import { startQuery } from '../graphql';

// Said: a handler beside the values is not how the package reads them, and nothing else names a field. Was: silent, with
// only what the handler reads selected.
export function Handler() {
  const todo = startQuery().todos()[0]!;
  return <Form initialValues={todo} onSubmit={(values) => console.log(values.done)} />;
}
// A child naming a field by a string (`<Field name="text">`) is how it reads them (see `childColumns`): selected.
export function Fields() {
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
