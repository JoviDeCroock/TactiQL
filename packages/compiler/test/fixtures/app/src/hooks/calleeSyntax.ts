import { useDirect } from './calleeHooks';
import * as R from './calleeHooks';

// A project hook called by name, through a namespace with a dot or a literal key, a
// const alias of a key, and a property of a const object read either way.
const aliased = R['useAliased'];
const held = { use: R['useHeld'], other: R.useHeldBracket };
const KEY = 'useConstKey';

export function Direct() {
  return useDirect().text;
}

export function Dotted() {
  return R.useDotted().text;
}

export function Bracket() {
  return R['useBracket']().text;
}

export function TemplateKey() {
  return R[`useTemplateKey`]().text;
}

export function Aliased() {
  return aliased().text;
}

export function Held() {
  return held.use().text;
}

export function HeldBracket() {
  return held['other']().text;
}

// A key only the checker knows is not followed: the hook's module finds its callers by syntax.
export function ConstKey() {
  return R[KEY]().text;
}

// Nor is a destructured binding.
const { useDestructured } = R;

export function Destructured() {
  return useDestructured().text;
}
