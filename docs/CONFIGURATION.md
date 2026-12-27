# Configuration

## Inputs

| Input | Default | Description |
|---|---|---|
| `mindus_api_key` | required | Mindus Forge API key (read and write scopes). Use a repository secret. |
| `github_token` | `${{ github.token }}` | Token used for comments, branches and pull requests. |
| `task` | `auto` | auto, code-review, security, quality, tests, bug-fix, develop, docs, explain or analyze. |
| `prompt` | — | Task description (bug-fix, develop, docs) or focus. |
| `model` | `auto` | Model id from your account. "auto" only selects a free model. |
| `review_level` | `standard` | basic, standard or comprehensive. |
| `language` | `en` | Language of the reports. |
| `custom_instructions` | — | Project conventions given to the AI (2000 characters max). |
| `max_iterations` | `20` | Maximum agent steps. |
| `max_requests` | `25` | Maximum AI requests per run. |
| `max_credits` | `20` | Stop when this many credits have been charged. |
| `timeout_minutes` | `20` | Maximum duration of the run. |
| `run_tests` | `false` | Allow the development agent to execute the repository tests (runs repository and AI-written code). |
| `test_command` | — | Test command. Detected when empty. |
| `target_branch` | checked-out branch | Base of the pull request. Ignored on pull request events (the PR branch is used). |
| `create_pull_request` | `false` | Open a pull request with the changes. Otherwise only a patch is produced. |
| `allow_sensitive_changes` | `false` | Allow changes to manifests, build scripts and configuration. |
| `allow_fork_review` | `false` | Allow diff-only review of fork pull requests (pull_request_target). |
| `publish_comments` | `true` | Publish review comments and issue replies. |
| `fail_on_severity` | `none` | Fail the check on findings of this severity or higher: none, critical, high, medium, low, info. |
| `output_format` | `markdown` | Job summary format: markdown or json. |
| `mindus_api_url` | `https://forge.indpns.com` | Mindus Forge server. |
| `report_to_mindus` | `true` | Send status and report to your Mindus Forge account. |

Limits: `max_iterations` 1–60, `max_requests` 1–100, `timeout_minutes` 1–60, `prompt` 8000 characters.

`max_credits` is checked before each request using the credits already charged, so the last request can exceed it. `max_credits: 0` still allows free-model requests.

## Outputs

| Output | Content |
|---|---|
| `status` | `success`, `partial`, `failed` or `skipped` |
| `task` | Task executed |
| `findings_count` | Number of findings |
| `tests_status` | `passed`, `failed`, `error` or `not_run` |
| `pr_url` | Pull request opened by the agent |
| `report_path` | JSON report (in `RUNNER_TEMP`) |
| `patch_path` | Patch of the proposed changes |
| `outcome` | Development tasks: `completed`, `completed_untested`, `incomplete`, `limit_reached`, `tests_failed`, `conflict` or `publication_failed` |
| `tests_log_path` | Full test output (in `RUNNER_TEMP`) |

## Branches and conflicts
- The pull request targets, in order: the pull request's own branch (PR events), `target_branch`, the checked-out branch, the default branch (issue events), the workflow's branch. If none is known the run stops and asks for `target_branch`.
- Each file is compared with the commit the run started from. If the target moved, non-overlapping changes are merged. Overlapping ones are never overwritten: the agent opens a separate `-conflict-` pull request from the starting commit, or stops with a diagnostic. Nothing is force-pushed.

## Permissions

| Use | `permissions` |
|---|---|
| Analysis, tests | `contents: read` |
| Pull request review | `contents: read`, `pull-requests: write` |
| Changes with a pull request | `contents: write`, `pull-requests: write` |
| Issue replies | add `issues: write` |

## Protected files

The agent can never modify `.git/`, `.github/`, `action.yml` or `node_modules/`. Manifests, lock files, Dockerfiles, Makefiles, shell scripts and `*.config.js/ts` require `allow_sensitive_changes: true`. With `task: docs` only documentation files can change. A run changes at most 100 files. Only UTF-8 text files can be modified.

## Model
`auto` picks your account's default model if it is free, else the first free one. Paid models are used only when named.

## Keeping reports
```yaml
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: mindus-forge
          path: |
            ${{ steps.agent.outputs.report_path }}
            ${{ steps.agent.outputs.patch_path }}
```
(give the agent step `id: agent`).
