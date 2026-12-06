# Stats Worker

Receives the app's anonymous usage reports and stores them in Cloudflare D1. Free-tier sized: a report is one small
insert. What a report may contain is fixed in [`electron/telemetrySchema.ts`](../electron/telemetrySchema.ts), which
both the app and this Worker use, and is described to users in Settings > Telemetry.

## Deploy

```sh
cd stats-worker
npx wrangler d1 create tuska-stats          # put the database_id it prints into wrangler.toml
npx wrangler d1 execute tuska-stats --remote --file schema.sql
npx wrangler deploy
```

Then point the app at it: set `DEFAULT_TELEMETRY_URL` in [`electron/telemetry.ts`](../electron/telemetry.ts) to the
Worker's `/e` URL (ideally on your own domain, so the backend can change without a new app release). Until that is set
the app counts locally and sends nothing. `TUSKA_TELEMETRY_URL` overrides it for testing.

Keep Workers logs and Logpush off: they would record the sender's IP address, which this Worker deliberately never reads
or stores.

## Questions you can ask it

```sql
-- Reports per day (about the number of active installs that day; there is no install id, so no unique-user count)
SELECT day, COUNT(*) AS reports FROM reports GROUP BY day ORDER BY day;
-- Tasks finished with Done vs archived directly, this month
SELECT SUM(archived_done), SUM(archived_archive) FROM reports WHERE day >= date('now', 'start of month');
-- Average task length in minutes (each report carries a JSON array)
SELECT AVG(j.value) FROM reports, json_each(reports.task_minutes) AS j;
-- Reports by country and OS
SELECT country, os, COUNT(*) FROM reports GROUP BY country, os ORDER BY 3 DESC;
```

## Export

`npx wrangler d1 export tuska-stats --remote --output stats.sql` gives a plain SQL dump.
