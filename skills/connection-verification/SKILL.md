---
name: connection-verification
description: Confirm the selected business can read the intended account and reconcile the reported figures.
---
# Connection verification

- Start with the workspace target, existing connections and shared read tools. Spend one minimal request on identity before requesting a report. A saved ID, successful sign-in or list of tools proves only that step. Stop on a missing or ambiguous match.
- Record the requested and returned account, property or domain, route and check time. Mask identifiers in summaries. Omit tokens, authorization headers, private URLs and raw customer rows from error messages.
- Reconcile account totals with the campaign sum using the same currency, complete dates, timezone, attribution and conversion event. Record both values and any difference. Distinguish zero activity, missing fields, delayed data and a truncated response. Mark incomplete or inconsistent evidence degraded and state the smallest follow-up read.
- In a browser event review, separate an observed request attempt from platform receipt and attribution. Keep that review scoped to the requested page.
