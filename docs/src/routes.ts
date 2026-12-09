import { defineApp, group, route } from '@pracht/core';

export const app = defineApp({
  shells: { site: () => import('./site.tsx') },
  routes: [
    group({ shell: 'site', render: 'ssg', hydration: 'none' }, [
      route('/', () => import('./routes/overview.tsx'), { id: 'overview' }),
      route('/why', () => import('./routes/why.tsx'), { id: 'why' }),
      route('/get-started', () => import('./routes/get-started.tsx'), { id: 'get-started' }),
      route('/queries', () => import('./routes/queries.tsx'), { id: 'queries' }),
      route('/mutations', () => import('./routes/mutations.tsx'), { id: 'mutations' }),
      route('/pagination', () => import('./routes/pagination.tsx'), { id: 'pagination' }),
      route('/testing', () => import('./routes/testing.tsx'), { id: 'testing' }),
      route('/frameworks', () => import('./routes/frameworks.tsx'), { id: 'frameworks' }),
      route('/reference', () => import('./routes/reference.tsx'), { id: 'reference' }),
    ]),
  ],
});
