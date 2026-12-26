---
'@tactiql/compiler': patch
---

A test that renders a component of your app with another argument than the app passes there (`<Avatar user={todo.author} size={48} />` where the app fetches the avatar at 24) is now the error TACTIQL1320. Before, the test got the app's value for size 24 and nothing said so. Start a query in the test for what only the test shows.
