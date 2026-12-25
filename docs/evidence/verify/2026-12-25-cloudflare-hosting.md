<!-- File Description: Verification evidence log for hosting the Studio on Cloudflare instead of Vercel. -->
# 2026-12-25: Hosted Studio on Cloudflare

- **Branch / PR**: fm/aideos-cloudflare
- **Scope**: Feature Map row "Hosted Studio Deployment & Owner Auth": `wrangler.jsonc`, `cloudflare/worker.ts`, `.github/workflows/hosting.yml`, `vercel.json`
- **Risk tier**: Medium
- **Compared**: https://aideos.vercel.app and https://aideos.joshi-mani212005.workers.dev, both serving the same build (same file hashes) in front of the same Render backend

## Checks run

| Check | Result |
| --- | --- |
| 56 HTTP requests to both sites: built files, unknown addresses, read routes, 20 guard cases (writes, foreign origins, forged `X-Forwarded-Host`, no `Origin`) | 52 same status and body. All guard cases same. The 4 others are listed below |
| Headless Chrome, 18 views on both sites: Films, Words, Look, Cut, Check, a deep link and the home page, both example films, 1440 and 390 wide | 16 Studio views: 0 different pixels, same text, same API calls, no console errors. The 2 home page shots differ only because the page is animated; same text |
| 1200 API reads per site, 6 at a time | 1200 of 1200 answered 200 on both. Median 338 ms new, 280 ms old |
| `wrangler preview` | https://pr-test-aideos.joshi-mani212005.workers.dev answered the page, reads and guard cases the same way (deleted afterwards) |
| `studioApiGuard.test.ts`, root type-check, headers, eslint on the changed files | PASS (6 of 6 tests) |

Views that were still loading in the first run were compared again after they settled.

## Differences

- `/index.html` redirects to `/` (Vercel answers the page).
- `/robots.txt` is a default text from Cloudflare that blocks nobody (Vercel: 404).
- The wording of the 404 for a missing built file and of the 400 for an encoded `..` path.
- Built files no longer carry `Access-Control-Allow-Origin: *`. API answers never did.
- From India, this account's workers.dev traffic goes through Singapore, Vercel's through Mumbai.

## Not explained

During the first browser run, soon after the backend had restarted, one `GET /api/export/current` on the new site answered 520,
and two requests timed out on the network. None of it came back in the 1200 requests, the 600 more on the new address, or the second browser run.

## Reliability checklist

| Check | Status | Notes |
| --- | --- | --- |
| Real E2E run | PASS | Real Chrome on both live sites |
| Property test for new invariants | N/A | Three path rules, checked against the old site |
| Differential test on replacement | PASS | Old against new, above |
| Expect / golden test | N/A | No structured output |
| No sleeps in tests | N/A | No test changed |
| No mocks of thing under test | PASS | Live sites |
| Protected suites unloosened | PASS | No test changed |
| Weak-test audit | N/A | None removed |
| Independent review | PENDING | The author worked under a no-other-agents rule |
| Evidence log written | PASS | This file |

## Not tested

- `.github/workflows/hosting.yml` with real secrets: they do not exist yet.
- Behaviour past 100,000 Worker requests in one day.

## Fix attempts

- 0 of 3.
