// react-hook-form's hook reached through the app's own module (formsAppHooks.ts): this module imports no package, so
// the form rule does not run here, and what the hook is given is said as data handed to a package (TACTIQL1352).
import { useEffect } from 'react';
import { startQuery } from '../graphql';
import { useAppForm, useTodoForm } from './formsAppHooks';

export function ReExported() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register } = useAppForm({ defaultValues: todo });
  return <input {...register('text')} />;
}

export function Aliased() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  const { register, reset } = useTodoForm();
  useEffect(() => reset(todo), [todo, reset]);
  return <input {...register('done')} />;
}
