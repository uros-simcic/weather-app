# Weather App

**Live:** https://uros-simcic.github.io/weather-app/

A weather forecast for Brda, Slovenia, combining six numerical weather models
with local station observations.

Full behaviour is specified in [`SPEC.md`](SPEC.md); this page is the summary.

## The models being merged

| Model | Run by | Grid | Reaches |
|---|---|---|---|
| **ECMWF IFS** | ECMWF (Europe) | 25 km | 10 days |
| **ICON-D2** | DWD (Germany) | 2 km | 2 days |
| **ICON-EU** | DWD (Germany) | 7 km | 5 days |
| **ICON-2I** | ItaliaMeteo / ARPAE | 2 km | 3 days |
| **AROME** | GeoSphere Austria | 2.5 km | 2.5 days |
| **GFS** | NOAA (USA) | 13 km | 10+ days |

The three high-resolution regional models (ICON-D2, ICON-2I, AROME) resolve the
Brda hills and the Adriatic–Alpine boundary that coarse global models smooth
over, but only reach 2–3 days out. ECMWF and GFS carry the rest of the week.

## How they are merged

The forecast combines available models using variable-specific weights and a
LightGBM correction trained on historical Open-Meteo data. Backtesting selects
between the weighted blend and corrected forecasts. Results are recorded in
[`data/backtest_report.md`](data/backtest_report.md), while comparisons with
station measurements appear in
[`data/verification_report.md`](data/verification_report.md).

## How a day is divided

Each day is eight 3-hour blocks running midnight to midnight:

```
00-03  03-06  06-09  09-12  12-15  15-18  18-21  21-00
```

Every block belongs entirely to its own calendar day. None crosses midnight, and
a day's last block ends exactly where the next day's first begins, so no hour is
covered twice and none is missed. The daytime summary — the day's icon and rain
probability — is taken over 06:00–20:59, which is exactly the blocks `06-09`
through `18-21`, so the summary and the blocks it sits above always agree on
which hours count as daytime.

## The rest of the page

Current conditions combine available observations from ARSO stations at Bilje,
Nova Gorica and Vedrijan. The page displays the observation time.

Alongside: ARSO radar and satellite animations, hail probability sampled from
ARSO's INCA nowcast, and cross-check links to other forecasters.

GitHub Actions refreshes forecast and observation data on scheduled runs and
saves measurements for comparison. The static website displays these updates
through GitHub Pages.

Data: Open-Meteo (CC BY 4.0) · ARSO · ARPA FVG · GeoSphere Austria

## Observation publishing

The primary observation timer is the cron-only Cloudflare Worker in
`ops/weather-publisher.mjs`. Its UTC schedule is `7,22,37,52 * * * *`.
It dispatches `now.yml` on `master`; GitHub Actions fetches and publishes
the data. GitHub's hourly schedule remains a backup. Neither timer is a
guarantee of availability: check the deployed observation time and Sentinel.

Deploy through the Cloudflare dashboard without installing a CLI:
- Use Workers Free only. Confirm one free cron slot and quota headroom.
  Do not enable a paid plan, paid bindings, a trial or automatic upgrades.
- Create `weather-app-publisher` from the exact reviewed module.
  Disable workers.dev and preview URLs; add no domain, route or HTTP handler.
- Set `PUBLISH_ENABLED=false` initially. Add the UTC cron above.
- Store `GITHUB_DISPATCH_TOKEN` as a Worker secret. Use a fine-grained token
  limited to `uros-simcic/weather-app`, Actions: write, and automatic
  Metadata: read, expiring within 90 days. No Contents permission is needed.
  Actions: write can trigger other workflows in this repository too.
  Enter the credential directly in the dashboard, never in code or logs.
- Confirm Workers Free in the account before enabling `PUBLISH_ENABLED=true`.
  The configured cadence is 96 dispatch attempts per day, with no retries.
  Keep standard public GitHub-hosted runners and create no artifacts or caches.
- Verify four consecutive cron executions, successful publisher runs and
  deployments, fresh `now.json`, and a passing Sentinel monitor.
  Keep the original GitHub cadence until this check passes.
- Review 24 hours of run history for missed updates. Inspect dispatch errors
  in Cloudflare's invocation results; HTTP acceptance alone is not publishing
  success. Review token expiry before 90 days and replace it before expiry.

To stop external dispatches, set `PUBLISH_ENABLED=false` and disable the
Worker cron. The GitHub backup remains available. Revoke the dispatch token
if it may be exposed. A token expiration, quota exhaustion or provider outage
must stop dispatching rather than cause a paid upgrade.

Local checks require only installed Node.js:
`node tests/test_current_conditions.cjs` and
`node --test tests/test_weather_publisher.cjs`.
