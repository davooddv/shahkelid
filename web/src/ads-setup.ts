/** A percentage alone cannot be evaluated without its reference value. */
export function adsSetup(settings: Record<string, unknown> = {}) {
  const has = (key: string) => String(settings[key] ?? '').trim().length > 0;
  const spend = has('alert_spend_pct');
  const cost = has('alert_cost_pct');
  return {
    account: has('meta_account_id') || has('google_ads_customer_id'),
    conversion: has('ads_conversion_event'),
    alerts: spend || cost || has('alert_min_results'),
    needsBudget: spend && !has('ads_spend_plan'),
    needsTarget: cost && !has('target_cpl'),
  };
}
