**tactiql diff against origin/main (merge base 012345678)**: 2 operations changed.

<details>
<summary><code>PageQuery</code>: + done   in todo(id: $id)</summary>

```text
PageQuery   src/Page.tsx:4
  + done   in todo(id: $id)
      read at src/Page.tsx:5
  persisted id  6c18d37f5a1c → bf815d358476
```
</details>

<details>
<summary><code>Add_addTodoMutation</code>: + done   in the response: src/Page.tsx:5 reads Todo.done (mutationResults: 'shared', or its list's stableUnder)</summary>

```text
Add_addTodoMutation (mutation)   src/Add.tsx:5
  + done   in the response: src/Page.tsx:5 reads Todo.done (mutationResults: 'shared', or its list's stableUnder)
  persisted id  54dfb0e75906 → abb70a4d1f63
```
</details>
