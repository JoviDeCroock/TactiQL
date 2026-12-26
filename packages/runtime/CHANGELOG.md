# @tactiql/runtime

## 0.1.1

### Patch Changes

- [#6](https://github.com/JoviDeCroock/TactiQL/pull/6) [`3f9b100`](https://github.com/JoviDeCroock/TactiQL/commit/3f9b1000d112a74ff25363d575ade401e52dd281a15105e7c263cad03efd8d2a) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - The code of a component made with `lazy()`, or with `next/dynamic` in the query's module, loads beside the query, where the component is certain to render, instead of after the answer.

- [`6b04ab9`](https://github.com/JoviDeCroock/TactiQL/commit/6b04ab902239dd7228778b099142131fe7a5a0418c97b38f7518ec0db12569aa) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `next dev` with Cache Components no longer stops a page that fetches with "encountered unstable value `Date.now()`": on a server, urql's debug events are not sent.

- [#5](https://github.com/JoviDeCroock/TactiQL/pull/5) [`3006dd9`](https://github.com/JoviDeCroock/TactiQL/commit/3006dd9e79d60d6b10171191597fa79de4a3f4280fd3784d5b060797cc028607) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A refetch, a poll or a query asked again after a mutation keeps the objects that did not change: a `memo` row whose data is the same does not render again.
