---
'@tactiql/compiler': patch
---

`Object.assign(navigator, { clipboard: { writeText: vi.fn() } })` and `<StyledLink to={{ ...to }} />` are no longer errors where they hold no schema data.
