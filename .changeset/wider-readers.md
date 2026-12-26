---
'@tactiql/compiler': patch
---

Data handed to a place typed with some of its fields, and from there to code whose type names more of them, is now fetched
with those fields too. In this example the query left out `imageUrl`, and nothing said so:

```tsx
function image(account: { slug?: string; imageUrl?: string }) {
  return account.imageUrl ?? `/generated/${account.slug}.png`;
}

function Header({ account }: { account: { slug?: string; name?: string } }) {
  return <img src={image(account)} alt={account.name} />;
}
```

The same goes for data a hook returns with such a type, and data kept in a context, a store or an object with one.
