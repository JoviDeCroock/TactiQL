// react-hook-form 7: the form is given schema data (defaultValues, values, reset and the like) and the code names the
// fields it shows by their paths (register('text'), watch('author.name'), useWatch({ control, name })). Each path
// written out selects that field; what the form gives back (getValues(), handleSubmit's values, field.value) is read
// under the ordinary rules.
import { useEffect } from 'react';
import { Controller, useController, useFieldArray, useForm, useFormState, useWatch, type FieldPath } from 'react-hook-form';
import { startQuery, type Todo } from '../graphql';

export function Defaults() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register, watch } = useForm({ defaultValues: todo });
  return <form><input {...register('text')} /><p>{watch('author.name')}</p></form>;
}

export function Values() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const form = useForm({ values: todo });
  return <input type="checkbox" {...form.register('done')} />;
}

// One form given two queries' data: a path selects on each that has the field.
export function TwoQueries() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const viewer = startQuery().viewer!;
  const { register } = useForm({ values: { ...todo, ...viewer } });
  return <><input {...register('text')} /><input {...register('name')} /></>;
}

export function Reset() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register, reset } = useForm<Todo>();
  useEffect(() => reset(todo), [todo, reset]);
  return <input {...register('text')} />;
}

export function SetValues() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register, setValues, resetDefaultValues } = useForm<Todo>();
  useEffect(() => {
    setValues(todo);
    resetDefaultValues(todo);
  }, [todo, setValues, resetDefaultValues]);
  return <input type="checkbox" {...register('done')} />;
}

// Every method of the form that takes a path.
export function Keys() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const form = useForm({ defaultValues: todo });
  const clear = () => {
    form.setValue('text', '');
    form.getFieldState('done');
    form.resetField('tags');
    void form.trigger(['author.name']);
    form.setFocus('text');
    form.setError('done', { type: 'manual' });
    form.clearErrors('text');
    form.unregister('text');
  };
  return <button onClick={clear}>{String(form.getValues('author.id'))}</button>;
}

export function Deps() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register } = useForm({ defaultValues: todo });
  return <input {...register('text', { deps: ['done'] })} />;
}

// A path with a step known only when the program runs: the list's items are selected at that path.
export function TemplateKey({ at }: { at: number }) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register } = useForm({ defaultValues: todo });
  return <input {...register(`tags.${at}`)} />;
}

// A path known only when the program runs: TACTIQL1013.
export function RuntimeKey({ field }: { field: FieldPath<Todo> }) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register } = useForm({ defaultValues: todo });
  return <input {...register(field)} />;
}

// What the form gives back is the data it was given, read under the ordinary rules.
export function GetValues() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const form = useForm({ defaultValues: todo });
  return <p>{form.getValues().text}{String(form.watch().done)}</p>;
}

export function GetValuesAt() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { getValues } = useForm({ defaultValues: todo });
  return <p>{getValues('author')?.name}</p>;
}

export function Submit() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { handleSubmit } = useForm({ defaultValues: todo });
  return <form onSubmit={handleSubmit((values) => console.log(values.author?.name))} />;
}

export function WatchCallback() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { watch } = useForm({ defaultValues: todo });
  useEffect(() => {
    const subscription = watch((values) => console.log(values.done));
    return () => subscription.unsubscribe();
  }, [watch]);
  return null;
}

export function Subscribe() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { subscribe } = useForm({ defaultValues: todo });
  useEffect(() => subscribe({ formState: { values: true }, callback: ({ values }) => console.log(values.text) }), [subscribe]);
  return null;
}

export function Validate() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register } = useForm({ defaultValues: todo });
  return <input {...register('text', { validate: (value, values) => value.length > 0 || values.done })} />;
}

export function DefaultsBack() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { formState } = useForm({ defaultValues: todo });
  return <p>{formState.defaultValues?.tags?.join(', ')}</p>;
}

// Errors are messages and flags, not data: only the path given to register is selected.
export function ErrorsOnly() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register, formState } = useForm({ defaultValues: todo });
  return <><input type="checkbox" {...register('done')} /><p>{formState.errors.text?.message}</p></>;
}

// The hooks and components given the form's control, in this module.
export function Hooks() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { control } = useForm({ defaultValues: todo });
  const tags = useWatch({ control, name: 'tags' });
  const { field } = useController({ control, name: 'text' });
  const { isDirty } = useFormState({ control, name: 'done' });
  return <p>{tags.join(', ')}{field.value}{String(isDirty)}</p>;
}

export function ControllerRender() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { control } = useForm({ defaultValues: todo });
  return <Controller control={control} name="done" render={({ field }) => <input type="checkbox" checked={field.value} onChange={field.onChange} />} />;
}

export function FieldArray() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { control } = useForm({ defaultValues: todo });
  const { fields } = useFieldArray({ control, name: 'author.todos' });
  return <ul>{fields.map((field) => <li key={field.id}>{field.text}</li>)}</ul>;
}

// A handler of this module given only to the form's handleSubmit is followed as one written there.
function save(values: Todo) {
  console.log(values.text);
}

export function NamedSubmit() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { handleSubmit, register } = useForm({ defaultValues: todo });
  return <form onSubmit={handleSubmit(save)}><input type="checkbox" {...register('done')} /></form>;
}

const onValid = (values: Todo) => console.log(values.author?.name);

export function ConstSubmit() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { handleSubmit, register } = useForm({ defaultValues: todo });
  return <form onSubmit={handleSubmit(onValid)}><input type="checkbox" {...register('done')} /></form>;
}

// Data given at a path: the paths below it select on it.
export function SetValueAt() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register, setValue } = useForm<Todo>();
  useEffect(() => setValue('author', todo.author), [todo, setValue]);
  return <input {...register('author.name')} />;
}

// A copy of the data with a member the code adds, the viewer or an object that holds it: a path below the member selects
// on the viewer. The rest are the todo's. Written in place and in a const.
export function AddedMember() {
  const query = startQuery();
  const todo = query.todos({ limit: 1 })[0]!;
  const { register } = useForm({ defaultValues: { ...todo, owner: query.viewer! } });
  return <><input {...register('owner.name')} /><input {...register('text')} /></>;
}

export function AddedInConst() {
  const query = startQuery();
  const row = { ...query.todos({ limit: 1 })[0]!, owner: query.viewer! };
  const { handleSubmit, register } = useForm({ values: row });
  return <form onSubmit={handleSubmit((values) => console.log(values.owner.name))}><input type="checkbox" {...register('done')} /></form>;
}

export function AddedBelow() {
  const query = startQuery();
  const todo = query.todos({ limit: 1 })[0]!;
  const { watch } = useForm({ values: { ...todo, meta: { by: query.viewer! }, owners: [query.viewer!] } });
  return <p>{watch('meta.by.name')}{watch('owners.0.name')}{watch('text')}</p>;
}

export function CastKey({ field }: { field: string }) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { watch } = useForm({ defaultValues: { ...todo } });
  return <p>{watch(field as any)}</p>;
}

export function ConstOfConsts() {
  const { watch } = useForm({ defaultValues: startQuery().todos({ limit: 1 })[0]! });
  const one = 'text' as const;
  const two = one;
  const three = two;
  const four = three;
  const five = four;
  return <p>{watch(five)}</p>;
}
export function FiveConditions() {
  const { watch } = useForm({ defaultValues: startQuery().todos({ limit: 1 })[0]! });
  const kind = window.location.hash.length;
  return <p>{watch(kind === 1 ? 'done' : kind === 2 ? 'done' : kind === 3 ? 'done' : kind === 4 ? 'done' : kind === 5 ? 'author.name' : 'text')}</p>;
}
export function TooManyConsts() {
  const { watch } = useForm({ defaultValues: startQuery().todos({ limit: 1 })[0]! });
  const one = 'text' as const;
  const two = one, three = two, four = three, five = four, six = five, seven = six, eight = seven, nine = eight, ten = nine;
  return <p>{watch(ten)}</p>;
}
