# Changelog

## Unreleased
- Release workflow: can be run again safely (an existing release is completed, not recreated), can be started manually for an existing tag, and never force-pushes `v1`. No change to the Action itself.
- Release workflow: the tag is resolved once and passed to each step; spaces and a capital `V` typed in the manual form are accepted, and a refused value is shown in the error.

## 1.1.1
### Fixed
- Failed test execution is reported as incomplete/partial rather than as completed without verification.
- Long-file reads and bounded pagination no longer allow incomplete source content to be mistaken for a complete file; full-file replacement is blocked when the read is incomplete.
- Added regression coverage for these safety and reporting cases; synchronized the bundled `dist/index.js`.

### Security
- GitHub Actions dependencies in the CI and release workflows are pinned to full commit SHAs.

## 1.1.0
### Fixed
- `"file" changed on "main": publication cancelled`: the pull request now targets the branch that was actually checked out (and no longer silently `main`), and changes are compared with the commit the run started from.
- Branches that moved during the run: non-overlapping changes are merged (3-way); real conflicts are never overwritten (separate conflict pull request, or a detailed error).
- Long files can be rewritten in several steps (`append_file`); truncated model answers no longer end the run at once.
- SEARCH/REPLACE works on CRLF files and line endings are preserved. Redaction markers can no longer be written into files.
- Test output keeps the failure summary instead of only its beginning.
- Python tests no longer reuse stale bytecode right after a fix (`PYTHONDONTWRITEBYTECODE`).
- A publication error keeps the patch and is reported as `publication_failed`.

### Added
- Inputs `target_branch`; outputs `outcome`, `tests_log_path`.
- Agent actions `rename_file`, `append_file`, `test_log`.
- Tests are run before any change, and `finish` is refused while they fail.
- An existing pull request of the same branch is updated (your text in its description is kept).

### Changed
- Defaults: `max_iterations` 20 (was 8, limit 60), `max_requests` 25 (was 10), `timeout_minutes` 20 (was 15). Runs can use more requests and credits; lower them if needed.
- A run changes at most 100 files (was 30).
- Code changes whose tests fail end with status `failed`; unverified code changes stay `partial`.

## 1.0.1
- Agent works within small request limits (e.g. Groq 8,000 tokens per minute): the last file read is no longer dropped.
- Large files are read in pages instead of being silently truncated.

## 1.0.0
First version: pull request review, security and quality analysis, tests, repository explanation, bounded development agent (bug fix, development, documentation), optional pull requests, job summary, Mindus Forge run tracking.
