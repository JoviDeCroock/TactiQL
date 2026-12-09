export const repository = 'https://github.com/JoviDeCroock/NoGQL';
export const guides = [
  { path: 'get-started', title: 'Get started', summary: 'Run the example app and print your first operation.' },
  { path: 'queries', title: 'Queries and fragments', summary: 'Follow a field through a hook, a prop, and a child component.' },
  { path: 'mutations', title: 'Mutations and lists', summary: 'Change a todo and see which screens update.' },
  { path: 'testing', title: 'Testing and diagnostics', summary: 'Build a fixture and trace a field back to its reader.' },
] as const;

export const base = import.meta.env.BASE_URL;
export function metadata(title: string, description: string) {
  return { title: `${title} · NoGQL`, meta: [{ name: 'description', content: description }] };
}
