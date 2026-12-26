# API integration

Base URL: `mindus_api_url` + `/api/v1`. Authentication: `Authorization: Bearer <API key>`. Responses use the platform envelope `{success, data}` or `{success: false, error, code}`.

| Call | Scope | Use |
|---|---|---|
| `GET /models` | read | Model choice and token limits |
| `POST /chat/completions` | write | All AI requests (billed and limited as usual) |
| `POST /github-agent/runs` | write | Status and report (optional server feature) |

Retries: up to 3 for `RATE_LIMITED`, `MODEL_RATE_LIMITED`, `TOO_MANY_CONCURRENT_REQUESTS`, `SERVER_BUSY`, 502/503/504 and network errors, honouring `Retry-After`. `DAILY_LIMIT` and 402 are not retried. A chat request that timed out is not repeated, to avoid being charged twice.

## Run report
`POST /github-agent/runs` is idempotent on `run_uid` (`gh-<run id>-<attempt>-<task>`): `run_uid`, `repository`, `task`, `status`, `run_url`, `pr_url`, `model`, `summary`, `requests`, `credits_charged`, `tokens` and `report` (analyzed and modified files, findings, recommendations, tests). It contains file paths and finding text; set `report_to_mindus: false` to send nothing. A 404/405 is treated as "tracking not deployed".

Users read their runs with `GET /github-agent/runs`, `GET /github-agent/runs/{run_id}` or the `/github-agent` page.
