# Installation

## Users
1. **API key.** In Mindus Forge, open *API Keys* and create a key with `read` and `write`. Use one key per repository.
2. **Secret.** GitHub repository → *Settings → Secrets and variables → Actions → New repository secret*: `MINDUS_API_KEY`.
3. **Pull requests (only for `create_pull_request: true`).** *Settings → Actions → General → Workflow permissions* → enable *Allow GitHub Actions to create and approve pull requests*.
4. **Workflow.** Copy a file from [`examples/`](../examples) into `.github/workflows/`.

Requirements: a runner with Node 24 support (current GitHub-hosted runners have it). Tasks other than pull request review need `actions/checkout` first. `security` / `analyze` use `npm audit` or `pip-audit` only if available on the runner; otherwise the report says so.

Run tracking in Mindus Forge requires the server-side *GitHub Agent* integration. Without it the Action still works and logs that tracking is unavailable.

## Maintainers: publishing version 1.0.0
The repository must be created first (`MindusX/mindus-forge-github-action`).

```bash
npm install                 # creates package-lock.json: commit it
npm run typecheck && npm test && npm run build && npm run validate
git init && git add -A && git commit -m "Mindus Forge GitHub Agent 1.0.0"
git branch -M main
git remote add origin git@github.com:MindusX/mindus-forge-github-action.git
git push -u origin main
git tag v1.0.0 && git push origin v1.0.0
```

The *Release* workflow tests the tag, creates the GitHub release and creates the `v1` tag if missing. `dist/index.js` must be committed: GitHub runs it directly.

Publishing to the Marketplace is a separate manual step on the release page and is subject to GitHub's requirements.

## Updating an existing repository to 1.1.0
Replace the repository files with the new ones, keeping `.gitignore` from this package (`dist/` must not be ignored). Then:

```bash
npm install
npm run typecheck && npm test && npm run build && npm run validate
git add -A && git add -f dist/index.js
git commit -m "Mindus Forge GitHub Agent 1.1.0"
git push origin main
git tag v1.1.0 && git push origin v1.1.0
```

The *Release* workflow creates the GitHub release, or completes an existing one. It can be run again safely: *Actions → Release → Run workflow*, with the tag name.

It creates `v1` if missing but never force-pushes it. For each later version, move it yourself once the release is verified, so that workflows using `@v1` pick it up:

```bash
git fetch origin --tags --force
git tag -f v1 v1.2.0^{commit}      # the new version
git push origin v1 --force
```
