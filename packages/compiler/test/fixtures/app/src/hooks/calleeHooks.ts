import { startQuery } from '../graphql';

// One hook per way calleeSyntax.ts calls it: each query selects what its caller reads.
export function useDirect() {
  return startQuery().todo({ id: '1' })!;
}

export function useDotted() {
  return startQuery().todo({ id: '1' })!;
}

export function useBracket() {
  return startQuery().todo({ id: '1' })!;
}

export function useTemplateKey() {
  return startQuery().todo({ id: '1' })!;
}

export function useAliased() {
  return startQuery().todo({ id: '1' })!;
}

export function useHeld() {
  return startQuery().todo({ id: '1' })!;
}

export function useHeldBracket() {
  return startQuery().todo({ id: '1' })!;
}

export function useConstKey() {
  return startQuery().todo({ id: '1' })!;
}

export function useDestructured() {
  return startQuery().todo({ id: '1' })!;
}
