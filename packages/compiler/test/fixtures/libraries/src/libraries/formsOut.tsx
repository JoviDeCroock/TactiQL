// react-hook-form 7: where the form, or its values, leave what the compiler follows. Each keeps TACTIQL1352 at the data
// given to useForm, naming where the form went.
import { useRef } from 'react';
import { FormProvider, useForm, useFormContext, type Resolver, type ResolverResult, type UseFormReturn } from 'react-hook-form';
import { startQuery, type Todo } from '../graphql';

function ProvidedFields() {
  const { register } = useFormContext<Todo>();
  return <input {...register('text')} />;
}

export function Provider() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const methods = useForm({ defaultValues: todo });
  return <FormProvider {...methods}><ProvidedFields /></FormProvider>;
}

const resolver: Resolver<Todo> = async (values): Promise<ResolverResult<Todo>> =>
  values.text ? { values, errors: {} } : { values: {}, errors: { text: { type: 'required', message: 'Write something' } } };

export function WithResolver() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register } = useForm({ defaultValues: todo, resolver });
  return <input type="checkbox" {...register('done')} />;
}

function PassedFields({ form }: { form: UseFormReturn<Todo> }) {
  return <input {...form.register('text')} />;
}

export function PassedToComponent() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const form = useForm({ defaultValues: todo });
  return <PassedFields form={form} />;
}

function useTodoForm(todo: Todo) {
  return useForm({ defaultValues: todo });
}

export function FromHook() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register } = useTodoForm(todo);
  return <input {...register('text')} />;
}

export function KeptInRef() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const form = useForm({ defaultValues: todo });
  const kept = useRef(form);
  return <input {...kept.current.register('text')} />;
}

export function AsyncDefaults() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register } = useForm<Todo>({ defaultValues: async () => todo });
  return <input {...register('text')} />;
}

function shared(values: Todo) {
  console.log(values.text);
}

// A handler also called elsewhere, and one from the props.
export function SharedHandler() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { handleSubmit, register } = useForm({ defaultValues: todo });
  shared(todo);
  return <form onSubmit={handleSubmit(shared)}><input {...register('done')} /></form>;
}

export function PropHandler({ onSave }: { onSave: (values: Todo) => void }) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { handleSubmit, register } = useForm({ defaultValues: todo });
  return <form onSubmit={handleSubmit(onSave)}><input {...register('done')} /></form>;
}
