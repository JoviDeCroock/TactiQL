import { Field, Form, Formik, useFormik, useField, FieldArray } from 'formik';
import { useForm } from '@tanstack/react-form';
import { startQuery, type Todo, type User } from '../graphql';
export { __React, __ReactDOM } from './_rt';

// formik, the docs' first example: initialValues, <Field name>, values in the render function.
export function FormikRender() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return (
    <Formik initialValues={todo} onSubmit={(values) => console.log(values.done)}>
      {({ values }) => <Form><Field name="text" /><p>{values.author?.name}</p></Form>}
    </Formik>
  );
}

// formik: a nested field name.
export function FormikNested() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Formik initialValues={todo} onSubmit={() => {}}><Form><Field name="author.name" /></Form></Formik>;
}

// useFormik: formik.values.x and getFieldProps.
export function UseFormik() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const formik = useFormik({ initialValues: todo, onSubmit: () => {} });
  return <form onSubmit={formik.handleSubmit}><input {...formik.getFieldProps('text')} /><p>{formik.values.tags.join(', ')}</p></form>;
}

// formik: a field component of the app reading by name (useField).
function TextInput({ name }: { name: string }) {
  const [field] = useField(name);
  return <input {...field} />;
}
export function FormikUseField() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Formik initialValues={todo} onSubmit={() => {}}><Form><TextInput name="text" /></Form></Formik>;
}

// formik: a FieldArray over a list.
export function FormikFieldArray() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return (
    <Formik initialValues={todo} onSubmit={() => {}}>
      {({ values }) => <Form><FieldArray name="tags" render={() => values.tags.map((_tag, index) => <Field key={index} name={`tags.${index}`} />)} /></Form>}
    </Formik>
  );
}

// @tanstack/react-form, the docs' first example: defaultValues, form.Field by name, field.state.value. The query's
// object is the form's values, typed by the fields the form edits: the package's field names (DeepKeys) do not end on
// the generated type, which is cyclic (User.todos), and tsc fails (TS2589). So the direct form, useForm({ defaultValues:
// todo }), is no probe: an app cannot compile it, and what it costs is tsc's own (a minute of checking).
type TodoValues = Pick<Todo, 'text' | 'done'>;
export function TanStackForm() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const values: TodoValues = todo;
  const form = useForm({ defaultValues: values, onSubmit: async ({ value }) => console.log(value.done) });
  return (
    <form onSubmit={(event) => { event.preventDefault(); void form.handleSubmit(); }}>
      <form.Field name="text" children={(field) => <input value={field.state.value} onChange={(event) => field.handleChange(event.target.value)} />} />
    </form>
  );
}

// @tanstack/react-form: a nested name, and form.Subscribe over the values.
type TodoAuthorValues = Pick<Todo, 'tags'> & { readonly author: Pick<User, 'name'> | null };
export function TanStackFormNested() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const values: TodoAuthorValues = todo;
  const form = useForm({ defaultValues: values });
  return (
    <div>
      <form.Field name="author.name" children={(field) => <input value={field.state.value ?? ''} readOnly />} />
      <form.Subscribe selector={(state) => state.values.tags} children={(tags) => <p>{tags.join(', ')}</p>} />
    </div>
  );
}
