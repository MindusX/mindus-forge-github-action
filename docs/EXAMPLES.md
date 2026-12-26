# Examples

The same files are in [`examples/`](../examples). Adapt branch names and setup steps to your project.

## Bug fix from a labeled issue

`examples/bug-fix.yml`

```yaml
name: Mindus Forge bug fix
on:
  issues:
    types: [labeled]
permissions:
  contents: write
  pull-requests: write
  issues: write
concurrency:
  group: mindus-forge-bug-fix-${{ github.event.pull_request.number || github.event.issue.number || github.ref }}
  cancel-in-progress: false
jobs:
  mindus-forge:
    if: github.event.label.name == 'mindus-agent'
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v5
        with:
          persist-credentials: false
      - name: Mindus Forge Agent
        uses: MindusX/mindus-forge-github-action@v1
        with:
          mindus_api_key: ${{ secrets.MINDUS_API_KEY }}
          create_pull_request: true
          max_iterations: 12
          max_requests: 14
```

## Issue and comment commands

`examples/comment-commands.yml`

```yaml
name: Mindus Forge commands
on:
  issue_comment:
    types: [created]
permissions:
  contents: write
  pull-requests: write
  issues: write
concurrency:
  group: mindus-forge-comment-commands-${{ github.event.pull_request.number || github.event.issue.number || github.ref }}
  cancel-in-progress: false
jobs:
  mindus-forge:
    if: startsWith(github.event.comment.body, '/mindus')
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v5
        with:
          persist-credentials: false
      - name: Mindus Forge Agent
        uses: MindusX/mindus-forge-github-action@v1
        with:
          mindus_api_key: ${{ secrets.MINDUS_API_KEY }}
          create_pull_request: true
```

## Documentation update

`examples/docs-update.yml`

```yaml
name: Mindus Forge documentation
on:
  push:
    branches: [main]
    paths: ['src/**']
permissions:
  contents: write
  pull-requests: write
concurrency:
  group: mindus-forge-docs-update-${{ github.event.pull_request.number || github.event.issue.number || github.ref }}
  cancel-in-progress: false
jobs:
  mindus-forge:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v5
        with:
          persist-credentials: false
      - name: Mindus Forge Agent
        uses: MindusX/mindus-forge-github-action@v1
        with:
          mindus_api_key: ${{ secrets.MINDUS_API_KEY }}
          task: docs
          prompt: 'Update the documentation so it matches the code.'
          create_pull_request: true
```

## Read-only review of fork pull requests

`examples/fork-review.yml`

```yaml
name: Mindus Forge fork review
on:
  pull_request_target:
    types: [opened, synchronize]
permissions:
  contents: read
  pull-requests: write
concurrency:
  group: mindus-forge-fork-review-${{ github.event.pull_request.number || github.event.issue.number || github.ref }}
  cancel-in-progress: false
jobs:
  mindus-forge:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - name: Mindus Forge Agent
        uses: MindusX/mindus-forge-github-action@v1
        with:
          mindus_api_key: ${{ secrets.MINDUS_API_KEY }}
          task: code-review
          allow_fork_review: true
          max_requests: 4
```

## Manual development task (runs tests: read SECURITY.md first)

`examples/manual-task.yml`

```yaml
name: Mindus Forge task
on:
  workflow_dispatch:
    inputs:
      prompt:
        description: Development task
        required: true
permissions:
  contents: write
  pull-requests: write
concurrency:
  group: mindus-forge-manual-task-${{ github.event.pull_request.number || github.event.issue.number || github.ref }}
  cancel-in-progress: false
jobs:
  mindus-forge:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v5
        with:
          persist-credentials: false
      - name: Mindus Forge Agent
        uses: MindusX/mindus-forge-github-action@v1
        with:
          mindus_api_key: ${{ secrets.MINDUS_API_KEY }}
          task: develop
          prompt: ${{ inputs.prompt }}
          create_pull_request: true
          run_tests: true
```

## Pull request review

`examples/pr-review.yml`

```yaml
name: Mindus Forge review
on:
  pull_request:
    types: [opened, synchronize, reopened]
permissions:
  contents: read
  pull-requests: write
concurrency:
  group: mindus-forge-pr-review-${{ github.event.pull_request.number || github.event.issue.number || github.ref }}
  cancel-in-progress: false
jobs:
  mindus-forge:
    if: github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - name: Mindus Forge Agent
        uses: MindusX/mindus-forge-github-action@v1
        with:
          mindus_api_key: ${{ secrets.MINDUS_API_KEY }}
          task: code-review
          review_level: comprehensive
```

## Weekly analysis

`examples/scheduled-analysis.yml`

```yaml
name: Mindus Forge weekly analysis
on:
  schedule:
    - cron: '0 6 * * 1'
permissions:
  contents: read
concurrency:
  group: mindus-forge-scheduled-analysis-${{ github.event.pull_request.number || github.event.issue.number || github.ref }}
  cancel-in-progress: false
jobs:
  mindus-forge:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v5
        with:
          persist-credentials: false
      - name: Mindus Forge Agent
        uses: MindusX/mindus-forge-github-action@v1
        with:
          mindus_api_key: ${{ secrets.MINDUS_API_KEY }}
          task: analyze
```

## Tests after a push

`examples/tests-on-push.yml`

```yaml
name: Mindus Forge tests
on:
  push:
    branches: [main]
permissions:
  contents: read
concurrency:
  group: mindus-forge-tests-on-push-${{ github.event.pull_request.number || github.event.issue.number || github.ref }}
  cancel-in-progress: false
jobs:
  mindus-forge:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v5
        with:
          persist-credentials: false
      - uses: actions/setup-node@v5
        with:
          node-version: 24
      - run: npm ci   # adapt to your project
      - name: Mindus Forge Agent
        uses: MindusX/mindus-forge-github-action@v1
        with:
          mindus_api_key: ${{ secrets.MINDUS_API_KEY }}
          task: tests
```
