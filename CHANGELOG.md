# Changelog

## 1.0.1
- Agent works within small request limits (e.g. Groq 8,000 tokens per minute): the last file read is no longer dropped.
- Large files are read in pages instead of being silently truncated.

## 1.0.0
First version: pull request review, security and quality analysis, tests, repository explanation, bounded development agent (bug fix, development, documentation), optional pull requests, job summary, Mindus Forge run tracking.
