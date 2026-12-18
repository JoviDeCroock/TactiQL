**tactiql diff against origin/main (merge base 012345678)**: 1 new request.

<details>
<summary><code>Search_FoundQuery</code>: new request: search(text: "a") { ... on Todo { id text } ... on User { id name } }</summary>

```text
Search_FoundQuery   src/Search.tsx:4
  new request: search(text: "a") { ... on Todo { id text } ... on User { id name } }
      list search(text: "a"): unbounded
```
</details>
