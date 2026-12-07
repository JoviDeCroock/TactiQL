'use server';
import { revalidatePath } from 'next/cache';
import { getApi } from '../api';

/**
 * A server action: the mutation runs on the server. Server components showing the todo
 * render again (revalidatePath); what the action returns is handed to the tab's client
 * (`api.accept`), which updates the startQuery() readers on screen.
 */
export async function toggleOnServer(id: string) {
  const todo = await getApi().mutation.toggleTodo({ id });
  revalidatePath(`/todos/${id}`);
  return { __typename: todo.__typename, id: todo.id, status: todo.status };
}
