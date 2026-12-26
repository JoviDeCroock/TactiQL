---
'@tactiql/compiler': patch
'@tactiql/runtime': patch
---

A subscription's event carries the objects without key fields that your screens show of the object it changes (a price, a place), and writes them with its other fields. They kept their old value before, without a word. Where an event cannot carry all your queries read there, `tactiql print` names the field with the others the event does not update.
