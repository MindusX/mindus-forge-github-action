# Security

## Trust model
Trusted: the workflow file, its inputs and the Action code. **Untrusted**: repository files, diffs, titles, issues, comments, test output and AI answers.

| Risk | Protection |
|---|---|
| Fork pull request reaching secrets | Skipped by default. With `allow_fork_review`, only code review / security, through the GitHub API, without checkout or execution |
| Outsider triggering the agent | Comment and label events, and file changes on a PR, require write access |
| Loops | Bot senders ignored on push, issue and comment events; `[mindus-forge]` commits ignored |
| Prompt injection | Untrusted content is wrapped in random tags and declared as data. The limits below are enforced by code whatever the model answers |
| Dangerous edits | Path traversal and symlinks refused; CI files never writable; build files need approval |
| Unwanted merge | Separate branch and pull request only; reviews are always `COMMENT` |
| Overwriting others' work | 3-way comparison with the starting commit; no force push; the checkout is read from `.git` without running git |
| Secret leakage | Key and token masked; known secret formats redacted; `.env`, keys and similar files never read |
| Malicious markdown | Images, HTML, mentions and external links are neutralised in published text |

## Running tests executes code
With `run_tests: true`, `task: tests`, or any test command, the runner executes repository code — including code just written by the AI. Secret-like variables are removed from the test environment, but the tests run **as the same user** as the Action and could read them from the parent process. Therefore:

- keep `run_tests: false` unless you trust the repository and the people who can trigger the task;
- do not add other secrets to the job that runs the agent;
- always use `persist-credentials: false` on checkout;
- never combine `pull_request_target` with a checkout of the pull request head.

## Data sent to Mindus Forge
Parts of diffs and files needed for the task go to the model you chose through your account. Redaction is pattern-based and **cannot guarantee** that no sensitive data is included. Do not use the Action on code you may not send to an AI provider.

## Human approval
Nothing is merged. Protect your default branch and require reviews. `allow_sensitive_changes` is an approval given in advance for the whole run; review those pull requests with care.
