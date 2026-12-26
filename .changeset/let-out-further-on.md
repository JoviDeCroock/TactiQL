---
'@tactiql/compiler': patch
---

Data typed by some of its fields that is cast to `any` further on (`(account as any).isPrivate`), or read by a key (`Reflect.get(account, 'isPrivate')`), in a function the first one calls, through a const, a member or an item of a list, is followed there: the field is fetched, or the check says where it is lost. It was missing and nothing said so.

A component that hands such data to one function and casts it for another is no longer refused, and the error for a use the compiler cannot follow names the function it is in.
