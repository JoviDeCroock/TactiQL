**tactiql diff against origin/main (merge base 012345678)**: 2 operations changed.

<details>
<summary><code>Add_addTodoMutation</code>: + text   in the response: src/Details.tsx:5, src/List.tsx:5, src/Page.tsx:5 read Todo.text (mutationResults: 'shared', or its list's stableUnder) (and 1 more change)</summary>

```text
Add_addTodoMutation (mutation)   src/Add.tsx:5
  + text   in the response: src/Details.tsx:5, src/List.tsx:5, src/Page.tsx:5 read Todo.text (mutationResults: 'shared', or its list's stableUnder)
  ~ PageQuery is patched by it now (was asked again: when it holds the todo: reads Todo.comments(first:), reads Todo.text)
  persisted id  1230720abd89 → 54dfb0e75906
```
</details>

<details>
<summary><code>PageQuery</code>: - comments(first: 2) { id }   in todo(id: $id)</summary>

```text
PageQuery   src/Page.tsx:4
  - comments(first: 2) { id }   in todo(id: $id)
  persisted id  6ba4ab55faec → 6c18d37f5a1c
```
</details>
