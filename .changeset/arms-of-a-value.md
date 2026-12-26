---
'@tactiql/compiler': patch
---

An `optimistic` value written as a condition, or a `patch` of several objects of one type, now shows what each arm and each object writes. Before, only the last one's lists, values and nested objects were known: another screen could throw or lose a field while the mutation ran, or go on showing the old value.
