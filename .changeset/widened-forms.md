---
'@tactiql/compiler': patch
---

Data typed by some of its fields and handed on is also followed where the function that reads more of it is generic (`<T extends Pictured>(account: T)`), takes it as `unknown` or `object` and casts or tests it (`(account as Pictured).imageUrl`, `'imageUrl' in account`), or is run through `.call`, `.apply`, `.bind` or `Reflect.apply`. The fields read there were missing and nothing said so.
