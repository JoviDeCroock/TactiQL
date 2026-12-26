---
'@tactiql/compiler': patch
---

A function put into an object of functions by a pattern (`[registry.text] = [other]`), a loop, its own method, or through something that holds it (`held.registry.text = other`, a `Map`, a function that returns it) is seen where the object is called: TACTIQL1055 says that what runs there is not known. The fields the new function reads were not fetched. Write it by the object's own name, or in the object.
