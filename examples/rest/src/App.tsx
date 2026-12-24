import { Suspense, useState } from 'react';
import { startQuery } from './graphql';
import { PostDetails } from './PostDetails';
import { PostRow } from './PostRow';

function Posts({ onOpen }: { onOpen: (id: string) => void }) {
  const posts = startQuery().posts({ limit: 10 });
  return <ul>{posts.map((post) => <PostRow key={post.id} post={post} onOpen={onOpen} />)}</ul>;
}

export function App() {
  const [open, setOpen] = useState<string>();
  return (
    <main>
      <h1>Posts</h1>
      <Suspense fallback={<p>Loading…</p>}>
        <Posts onOpen={setOpen} />
      </Suspense>
      {open && (
        <Suspense fallback={<p>Loading the post…</p>}>
          <PostDetails key={open} id={open} />
        </Suspense>
      )}
    </main>
  );
}
