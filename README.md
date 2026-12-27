# Mindus Forge GitHub Agent

AI code review, security analysis, testing and development tasks inside GitHub Actions, using **your Mindus Forge account** (same API keys, credits and limits — no separate billing).

> Version 1.1.1. Not published on the GitHub Marketplace.

## Quick start

1. Create a Mindus Forge API key with the `read` and `write` scopes.
2. Add it to your repository as the secret `MINDUS_API_KEY` (*Settings → Secrets and variables → Actions*).
3. Add `.github/workflows/mindus-forge.yml`:

```yaml
name: Mindus Forge review
on:
  pull_request:
permissions:
  contents: read
  pull-requests: write
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      # Reviews are read through the GitHub API; no checkout is needed.
      - uses: MindusX/mindus-forge-github-action@v1
        with:
          mindus_api_key: ${{ secrets.MINDUS_API_KEY }}
          task: code-review
```

## Tasks

| `task` | What it does | Changes files |
|---|---|---|
| `code-review` | Inline comments and a summary on a pull request | no |
| `security` | On a PR: security-only review. Otherwise: secret and risky-pattern scan, dependency audit, AI assessment | no |
| `quality` | Large files, deep nesting, duplication, AI recommendations | no |
| `tests` | Runs the project tests; the AI explains failures or suggests missing tests | no |
| `explain` | Describes the architecture | no |
| `analyze` | Security + quality + architecture | no |
| `bug-fix`, `develop`, `docs` | Bounded agent that reads, edits, creates, renames and deletes files, tests and corrects; optional pull request | yes |

With `task: auto`: pull request → `code-review`, push → `tests`, schedule → `analyze`, issue labeled `mindus-agent` → `bug-fix` (with the `bug` label) or `develop`, comment `/mindus <task> <text>` → that task (`review` and `fix` are accepted aliases). `workflow_dispatch` requires `task`.

## Safety defaults

- Fork pull requests are skipped. Read-only review can be enabled explicitly.
- Comment and label triggers require write access to the repository.
- The agent never pushes to the default branch and never merges or approves.
- `create_pull_request`, `run_tests` and `allow_sensitive_changes` are **off**.
- Known secret formats and sensitive files are redacted or excluded before anything is sent to the AI. Detection is pattern-based: it cannot recognise every secret.

Read [docs/SECURITY.md](docs/SECURITY.md) before enabling `run_tests`.

## Documentation

[Installation](docs/INSTALLATION.md) · [Configuration](docs/CONFIGURATION.md) · [Examples](docs/EXAMPLES.md) · [Architecture](docs/ARCHITECTURE.md) · [API integration](docs/API_INTEGRATION.md) · [Security](docs/SECURITY.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

## Limitations

- AI findings and changes can be wrong. Review them.
- One run uses several API requests; free accounts have a daily limit.
- Large diffs are split or truncated; anything not analyzed is listed in the report.
- A task that could not be finished is never reported as `success`: see the `outcome` output.
- To fix a bug with tests on a given branch, start from `examples/python-bug-fix.yml`.
