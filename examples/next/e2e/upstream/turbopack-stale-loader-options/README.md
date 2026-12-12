# Turbopack runs a webpack loader with the options of an earlier config (persistent dev cache)

A reproduction for Next.js, without tactiql. Not filed: filing it is the repository owner's decision.

## Report

**Title:** Turbopack (next dev, persistent cache) calls a webpack loader with the options of a previous `next.config` after the config changes

**Version:** next 16.5.0, macOS (Darwin 25), Node 22. `turbopackFileSystemCacheForDev` at its default (on).

**What happens.** A `turbopack.rules` loader gets its options from `next.config`. Run `next dev`, request a few routes, stop it. Change the loader's options in `next.config` and edit a module. Run `next dev` again over the same `.next`: some modules are transformed with the **old** options, often as well as with the new ones (the same module twice, once per option set), in the same worker processes.

**Expected.** After a config change, every loader call has the current options; a task cached with other options is not run again (or runs with the current ones).

**Why it matters.** A loader whose options say what it may do (here: whether a dev server writes a file into the project) keeps doing what the old config said until `.next/dev/cache` is deleted, and a loader that keeps state per option set (a compiler per worker) runs two of them side by side.

**Steps** (in this directory; with `next`, `react`, `react-dom` installed — `npm install` — or inside the TactiQL repository, which has them):

```sh
node run.mjs
```

`run.mjs`:
1. deletes `.next`, writes `options: { option: 'old' }` into `next.config.mjs`, runs `next dev`, requests `/`, `/other`, `/api`, stops it;
2. writes `options: { option: 'new', added: true }`, edits `app/message.js` (imported by all three routes), runs `next dev` over the same `.next`, requests the same routes, stops it;
3. prints every loader call of the second run, from `loader-calls.log` (the loader appends its `this.getOptions()` there), and `STALE: n of m …` with exit code 1 when any had the first run's options.

**Observed** (four runs): `STALE: 1 of 8`, `3 of 10`, `2 of 9`, and with the loader's `addDependency`/`addContextDependency` lines removed `1 of 8` in one run of two. For example:

```
run 2, pid 93553: app/other/page.js with {"option":"old"}
run 2, pid 93553: app/other/page.js with {"option":"new","added":true}
```

Deleting `.next/dev/cache` between the runs makes it go away.
