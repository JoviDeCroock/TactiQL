---
'@tactiql/cli': patch
---

On Windows, `tactiql transform` writes a project with modules outside its root (a monorepo's shared package) by their paths from the directory above both, and leaves out the modules of installed packages: it compared paths with backslashes to the compiler's, which have `/`.
