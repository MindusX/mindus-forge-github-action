# Architecture

```
GitHub event ─▶ config/inputs + github/events ─▶ security/guard ─▶ task
                                                                    │
        review/   (diff through the GitHub API, no code executed) ◀─┤
        analysis/ (local scan, dependency audit, overview)        ◀─┤
        testing/  (test detection and execution)                  ◀─┤
        agent/ + modifications/ (bounded loop, confined edits)    ◀─┘
                                   │
                  mindus/ (POST /api/v1/chat/completions)
                                   │
        reporting/ ─▶ job summary, PR comments, outputs, Mindus Forge run tracking
```

| Directory | Role |
|---|---|
| `src/config` | Input parsing and validation |
| `src/github` | Event mapping and REST client |
| `src/mindus` | Mindus Forge client: model choice, retries, budgets |
| `src/security` | Secret redaction and trigger authorization |
| `src/agent` | Prompts, action protocol, agent loop |
| `src/modifications` | Confined workspace, branch, commit and pull request |
| `src/review`, `src/analysis`, `src/testing`, `src/reporting` | Tasks and reports |

Choices:
- **No runtime dependencies**: `fetch` and the REST APIs only, bundled into `dist/index.js`.
- **Commits through the Git Data API**: no token is written to the git configuration.
- **Text action protocol**: the model can only request a fixed list of actions (plan, list, search, read, edit, write, append, rename, delete, run the configured tests, read the test log, finish). It cannot run commands.
- **Authorization is code, not prompt**: repository content cannot grant permissions.
- Nothing is executed on the Mindus Forge server.
