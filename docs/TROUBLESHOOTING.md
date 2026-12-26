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
| `... changed on "main": publication cancelled` | The branch moved during the run; run again |
| `Skipped: ...` | A safety rule or a non-matching event; the reason is in the log |
| `partial` | Not finished, not fully analyzed or untested: read the report notes |
| Tests `error` | Command missing or timed out; install dependencies first or set `test_command` |
| No workflow run on the agent's pull request | GitHub does not trigger workflows for pushes made with `GITHUB_TOKEN`; close and reopen the PR or run them manually |
