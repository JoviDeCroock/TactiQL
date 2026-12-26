---
'@tactiql/compiler': patch
---

Data put into a member typed `unknown` (`state?: unknown` of a location, `held: unknown` of a class) is an error where it is put in when something reads the member, with a cast, a guard or a call: TACTIQL1007 names the member and what takes the data out. The fields read there were in no query, and nothing said so. An object whose type only has such a member is no longer refused at a component the compiler cannot see into (`<Link to={{ ...location, state: { open: true } }} />`, TACTIQL1055), because data that would be in it is said where it is put.
