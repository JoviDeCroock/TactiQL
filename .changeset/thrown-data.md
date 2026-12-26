---
'@tactiql/compiler': patch
---

Schema data that is thrown is an error (TACTIQL1160): `throw result.problem`. What catches it has it typed `any` or `unknown`, so the fields read there were missing and nothing said so. Throw the fields: `throw new Error(result.problem.message)`.
