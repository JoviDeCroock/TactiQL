---
'@tactiql/compiler': patch
---

A form given a copy of the data with a member your code adds, `useForm({ defaultValues: { ...todo, owner: viewer } })`, reads the paths it is asked for: `register('owner.name')` selects `name` on the viewer. The copy in a const left the field out with nothing said; written in place it was refused and selected several levels of the schema.
