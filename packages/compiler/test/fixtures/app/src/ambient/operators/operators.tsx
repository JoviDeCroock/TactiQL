import { startQuery, type User } from '../../graphql';

export const CFG = { size: 32, big: 64 };
const KEY = 'size' as const;

// Over a prop: computed in the parent and passed (NOGQL1005 names the prop).
function Doubled({ user, n }: { user: User; n: number }) {
  return <i>{user.avatar({ size: n * 2 })}</i>;
}
function Added({ user, n }: { user: User; n: number }) {
  return <i>{user.avatar({ size: n + CFG.size })}</i>;
}
function Chosen({ user, big }: { user: User; big: boolean }) {
  return <i>{user.avatar({ size: big ? 64 : 32 })}</i>;
}
function Mixed({ user, big }: { user: User; big: boolean }) {
  return <i>{user.avatar({ size: big ? CFG.size * 2 : CFG.size })}</i>;
}
// A local: named as the leaf.
function Local({ user }: { user: User }) {
  let size = 8;
  size += 1;
  return <i>{user.avatar({ size: size + CFG.size })}</i>;
}
// Ambient only: a module const indexed by a module const is a value every query computes.
function Keyed({ user }: { user: User }) {
  return <i>{user.avatar({ size: CFG[KEY] })}</i>;
}
// The prop as passed: fine.
function Passed({ user, size }: { user: User; size: number }) {
  return <i>{user.avatar({ size })}</i>;
}

export function Operators({ n }: { n: number }) {
  const viewer = startQuery().viewer;
  return viewer && (
    <div>
      <Doubled user={viewer} n={n} />
      <Added user={viewer} n={n} />
      <Chosen user={viewer} big />
      <Mixed user={viewer} big={false} />
      <Local user={viewer} />
      <Keyed user={viewer} />
      <Passed user={viewer} size={n * 2} />
    </div>
  );
}
