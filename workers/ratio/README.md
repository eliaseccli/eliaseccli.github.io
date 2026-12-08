# ratio Worker

Data proxy for the TSLA / SPCX page (`/projects/ratio/`). Source of truth for the deployed Worker
`ratio` (https://ratio.eliaseccli.workers.dev/). It fetches TSLA, SPCX and EURUSD=X from Yahoo Finance,
aligns the two stock series on timestamps, adds the EUR/USD rate per point (`fx`, `fxNow`), caches per range,
and only answers requests from eliaseccli.com (plus localhost for development).

Deploy: the box's `wrangler` token has no access to the account, so it is deployed through the Cloudflare
connector (upload the module with `PUT /accounts/{account_id}/workers/scripts/ratio`).

Tests: `node test_align.js`
