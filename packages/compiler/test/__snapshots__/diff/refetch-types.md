**tactiql diff against origin/main (merge base 012345678)**: 1 operation changed.

<details>
<summary><code>Add_addTodoMutation</code>: ~ SidebarQuery is asked again after it: refetch: ['User'] names User (was not asked again) (and 1 more change)</summary>

```text
Add_addTodoMutation (mutation)   src/Add.tsx:5
  ~ SidebarQuery is asked again after it: refetch: ['User'] names User (was not asked again)
  ~ ListQuery is not asked again after it now: it holds none of the types refetch: ['User'] names (was asked again: list of Todo)
```
</details>
