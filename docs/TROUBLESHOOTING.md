# Troubleshooting

| Message | Cause and fix |
|---|---|
| `Missing "mindus_api_key"` | Secret not defined, or unavailable (forks, Dependabot) |
| `Invalid or revoked Mindus Forge API key` | Create a new key and update the secret |
| `Access denied` | The key needs `read` and `write`; check the model and plan |
| `Insufficient credits` | Add credits or use a free model |
| `Request limit reached` | Daily or rate limit; lower `max_requests` or retry later |
| `No free model available` | Set `model` |
| `check the "permissions" block` | Add the permissions from CONFIGURATION.md |
| `... pull request was refused` | Allow GitHub Actions to create pull requests |
| `Repository not found: add actions/checkout` | Add the checkout step |
| `Conflict on "file"` | The same lines were changed on the target during the run; resolve them, or run again from the new commit |
| `Cannot determine the target branch` | Set `target_branch` |
| Pull request targets the wrong branch | Check the `ref:` of `actions/checkout`, or set `target_branch` |
| `outcome: publication_failed` | The changes are in the patch (`patch_path`); read the error and check permissions |
| `outcome: tests_failed` | Read the report and `tests_log_path`; the changes are not considered complete |
| `outcome: limit_reached` | Raise `max_iterations`, `max_requests` or `timeout_minutes` |
| `No module named pytest` | Add `pip install pytest` before the agent step |
| `Protected file: ...` | Set `allow_sensitive_changes: true` and review the pull request carefully |
| `Request limit reached` with a free account | The platform limits free accounts per day (30 API requests by default) |
| `Skipped: ...` | A safety rule or a non-matching event; the reason is in the log |
| `partial` | Not finished, not fully analyzed or untested: read the report notes |
| Tests `error` | Command missing or timed out; install dependencies first or set `test_command` |
| No workflow run on the agent's pull request | GitHub does not trigger workflows for pushes made with `GITHUB_TOKEN`; close and reopen the PR or run them manually |
