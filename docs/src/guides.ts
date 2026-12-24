export const repository = 'https://github.com/JoviDeCroock/TactiQL';
export const guides = [
  { path: 'why', full: 'README', title: 'Why TactiQL?', summary: 'Decide when your components should own their data requirements.' },
  { path: 'get-started', full: 'setup', title: 'Install TactiQL', summary: 'Connect a React app to the public Countries API.' },
  { path: 'queries', full: 'queries', title: 'Queries and fragments', summary: 'Pass data to a child and fetch its fields with the parent.' },
  { path: 'mutations', full: 'mutations', title: 'Mutations', summary: 'Update a row and show pending, success, and error states.' },
  { path: 'pagination', full: 'pagination', title: 'Pagination', summary: 'Load more rows and retry a failed page.' },
  { path: 'testing', full: 'testing', title: 'Testing and diagnostics', summary: 'Test a screen and find the read behind a field.' },
  { path: 'frameworks', full: 'server', title: 'Preact and Next.js', summary: 'Choose a runtime and fetch server-rendered data.' },
  { path: 'reference', full: 'cli', title: 'API and CLI reference', summary: 'Look up runtime helpers, configuration, commands, and agent skills.' },
] as const;

export const base = import.meta.env.BASE_URL;
export function metadata(title: string, description: string) {
  return { title: `${title} · TactiQL`, meta: [{ name: 'description', content: description }] };
}
