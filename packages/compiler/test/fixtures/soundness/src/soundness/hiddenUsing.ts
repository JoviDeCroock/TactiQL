import { startQuery } from '../graphql';

// `using` runs `Symbol.dispose` (`await using`, `Symbol.asyncDispose`) where the block
// ends, before the read below it: a function out of sight there widens the guard. (Not
// run: Node 22 does not run `using`.)
interface P {
  on: boolean;
}

export function HiddenUsing(p: P, f: () => void) {
  const q = startQuery();
  {
    using resource = { [Symbol.dispose]: f };
    void resource;
  }
  return p.on ? q.viewer?.name : null;
}

export async function HiddenAwaitUsing(p: P, f: () => Promise<void>) {
  const q = startQuery();
  {
    await using resource = { [Symbol.asyncDispose]: f };
    void resource;
  }
  return p.on ? q.viewer?.name : null;
}

export function HiddenUsingMethod(p: P, f: () => void) {
  const q = startQuery();
  {
    using resource = {
      [Symbol.dispose]() {
        f();
      },
    };
    void resource;
  }
  return p.on ? q.viewer?.name : null;
}
