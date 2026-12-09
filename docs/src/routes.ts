import { defineApp, group, route } from '@pracht/core';

export const app = defineApp({
  shells: { site: () => import('./site.tsx') },
  routes: [
    group({ shell: 'site', render: 'ssg', hydration: 'none' }, [
      route('/', () => import('./routes/overview.tsx'), { id: 'overview' }),
      route('/get-started', () => import('./routes/get-started.tsx'), { id: 'get-started' }),
      route('/queries', () => import('./routes/queries.tsx'), { id: 'queries' }),
      route('/mutations', () => import('./routes/mutations.tsx'), { id: 'mutations' }),
      route('/testing', () => import('./routes/testing.tsx'), { id: 'testing' }),
    ]),
  ],
});
