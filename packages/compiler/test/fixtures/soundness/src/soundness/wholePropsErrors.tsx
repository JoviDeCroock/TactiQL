import { startQuery, type User } from '../graphql';

// Props handed on whole to a child that reads a field argument of them: TACTIQL1012, naming the prop that carries
// the value (`look` of `look.size`), not the field's argument.
function WholeFace({ user, look }: { user: User; look: { size: number; round: boolean } }) {
  return <img alt="" src={user.avatar({ size: look.size }) ?? undefined} />;
}
function WholeOuter(props: { user: User; look: { size: number; round: boolean } }) {
  return <WholeFace {...props} />;
}
function WholeSized({ user, size }: { user: User; size: number }) {
  return <img alt="" src={user.avatar({ size: size * 2 }) ?? undefined} />;
}
function WholeSizedOuter(props: { user: User; size: number }) {
  return <WholeSized {...props} />;
}
export function WholePage() {
  const viewer = startQuery().viewer;
  return viewer && <><WholeOuter user={viewer} look={{ size: 3, round: true }} /><WholeSizedOuter user={viewer} size={4} /></>;
}
