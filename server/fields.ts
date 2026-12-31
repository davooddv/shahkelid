// One catalogue of campaign settings, shared by the form in the panel, the chat planner and the builder agents.
type When = { k: string; in?: unknown[]; not?: unknown[] };
type FieldDef = {
  k: string; label: string; type?: 'text' | 'number' | 'select' | 'textarea' | 'toggle' | 'date';
  options?: (string | { value: string; label: string })[]; hint?: string; full?: boolean; placeholder?: string;
  def?: unknown; when?: When; essential?: boolean;
};
type SectionDef = { title: string; fields: FieldDef[]; when?: When };
export type Platform = 'meta' | 'google_ads';

const META: SectionDef[] = [
  { title: 'Basics', fields: [
    { k: 'objective', label: 'Objective', type: 'select', options: ['Leads', 'Sales', 'Traffic', 'Engagement', 'Awareness', 'App promotion'], def: 'Leads', essential: true },
    { k: 'conversion_location', label: 'Conversion location', type: 'select', options: ['Website', 'Instant form', 'Messenger', 'Calls', 'WhatsApp'], def: 'Website' },
    { k: 'promoting', label: 'What are we promoting?', type: 'textarea', full: true, placeholder: 'Product or service, the offer and its terms, who it is for.', essential: true },
    { k: 'landing_url', label: 'Landing page URL', placeholder: 'https://…', when: { k: 'conversion_location', in: ['Website', ''] }, essential: true },
    { k: 'conversion_event', label: 'Conversion event', placeholder: 'Lead', hint: 'The pixel or dataset event to optimise for. The strategist verifies it is firing.' },
    { k: 'special_ad_categories', label: 'Special ad category', type: 'select', options: ['None', 'Housing', 'Employment', 'Financial products and services', 'Social issues, elections or politics'], def: 'None' },
  ] },
  { title: 'Budget and bidding', fields: [
    { k: 'budget_level', label: 'Budget level', type: 'select', options: ['Campaign budget (Advantage+)', 'Ad set budgets'], def: 'Campaign budget (Advantage+)' },
    { k: 'daily_budget', label: 'Daily budget', type: 'number', placeholder: '40', essential: true },
    { k: 'start_date', label: 'Start date', type: 'date' }, { k: 'end_date', label: 'End date (optional)', type: 'date' },
    { k: 'bid_strategy', label: 'Bid strategy', type: 'select', options: ['Highest volume', 'Cost per result goal', 'Bid cap', 'ROAS goal'], def: 'Highest volume' },
    { k: 'bid_amount', label: 'Goal or cap amount', type: 'number', when: { k: 'bid_strategy', not: ['Highest volume', ''] } },
    { k: 'attribution', label: 'Attribution setting', type: 'select', options: ["Meta's default for the goal", '7-day click and 1-day view', '7-day click', '1-day click'], def: "Meta's default for the goal", hint: 'Traffic goals only accept 1-day click.' },
  ] },
  { title: 'Audience and placements', fields: [
    { k: 'locations', label: 'Locations', type: 'textarea', full: true, placeholder: 'Leave blank to use the workspace target area.', hint: 'Suburbs, postcodes or radius targets.' },
    { k: 'age_min', label: 'Minimum age', type: 'number', def: 25 }, { k: 'age_max', label: 'Maximum age', type: 'number', def: 65 },
    { k: 'gender', label: 'Gender', type: 'select', options: ['All', 'Women', 'Men'], def: 'All' },
    { k: 'advantage_audience', label: 'Advantage+ audience', type: 'toggle', def: true, hint: 'Let Meta expand beyond your suggestions.' },
    { k: 'audience_notes', label: 'Audiences, interests and exclusions', type: 'textarea', full: true, placeholder: 'Custom audiences to use or exclude, interests, lookalikes.' },
    { k: 'placements', label: 'Placements', type: 'select', options: ['Advantage+ placements', 'Feeds, Stories and Reels only', 'Manual (describe in notes)'], def: 'Advantage+ placements' },
  ] },
  { title: 'Creative and copy', fields: [
    { k: 'drive_url', label: 'Google Drive link to the ad images and videos', full: true, placeholder: 'https://drive.google.com/drive/folders/…', hint: 'The Ad Asset Producer imports every image and video, checks each against placement specs and queues the upload for your approval.' },
    { k: 'copy_mode', label: 'Ad copy', type: 'select', options: ['Write the copy for me', 'I will provide the copy'], def: 'Write the copy for me' },
    { k: 'cta', label: 'Call to action', type: 'select', options: ['Let the team choose', 'Learn more', 'Get quote', 'Book now', 'Contact us', 'Shop now', 'Sign up', 'Call now', 'Get directions'], def: 'Let the team choose' },
    { k: 'primary_text', label: 'Primary text', type: 'textarea', full: true, when: { k: 'copy_mode', in: ['I will provide the copy'] } },
    { k: 'headline', label: 'Headline', when: { k: 'copy_mode', in: ['I will provide the copy'] } },
    { k: 'ad_sets', label: 'Ad sets', type: 'number', hint: 'Leave blank for the strategist to decide.' }, { k: 'ads_per_set', label: 'Ads per ad set', type: 'number' },
  ] },
  { title: 'Tracking and notes', fields: [
    { k: 'utm_campaign', label: 'UTM campaign', placeholder: '2026-11_offer_region_leads' },
    { k: 'notes', label: 'Notes for the team', type: 'textarea', full: true },
  ] },
];

const GADS: SectionDef[] = [
  { title: 'Basics', fields: [
    { k: 'type', label: 'Campaign type', type: 'select', options: [{ value: 'search', label: 'Search' }, { value: 'pmax', label: 'Performance Max' }, { value: 'display', label: 'Display' }, { value: 'demand_gen', label: 'Demand Gen' }, {value:'shopping',label:'Standard Shopping'}], def: 'search', essential: true },
    { k:'non_political', label:'I confirm this campaign does not contain EU political advertising', type:'toggle', hint:'Required for direct creation. Leave off if unconfirmed.' },
    { k: 'goal', label: 'Goal', type: 'select', options: ['Leads', 'Sales', 'Website traffic', 'Phone calls', 'Store visits'], def: 'Leads' },
    { k: 'promoting', label: 'What are we promoting?', type: 'textarea', full: true, placeholder: 'Products or services, the offer and its terms, areas served.', essential: true },
    { k: 'landing_url', label: 'Landing page URL', when:{k:'type',not:['shopping']}, full: true, placeholder: 'https://…', essential: true },
  ] },
  { title: 'Budget and bidding', fields: [
    { k: 'daily_budget', label: 'Daily budget', type: 'number', placeholder: '50', essential: true },
    { k: 'bidding', label: 'Bidding', type: 'select', options: ['Let the team decide from the data', 'Maximise clicks', 'Maximise conversions', 'Target CPA', 'Target ROAS', 'Manual CPC'], def: 'Let the team decide from the data' },
    { k: 'target_cpa', label: 'Target CPA', type: 'number', when: { k: 'bidding', in: ['Target CPA'] } },
    { k: 'max_cpc', label: 'Maximum CPC', type: 'number', when: { k: 'bidding', in: ['Maximise clicks', 'Manual CPC'] } },
    { k: 'start_date', label: 'Start date', type: 'date' }, { k: 'end_date', label: 'End date (optional)', type: 'date' },
  ] },
  { title: 'Targeting', fields: [
    { k: 'locations', label: 'Locations', type: 'textarea', full: true, placeholder: 'Leave blank to use the workspace target area.', hint: 'Targeted by presence (people in the area), not interest.' },
    { k: 'languages', label: 'Languages', def: 'English',when:{k:'type',not:['shopping']} }, { k: 'ad_schedule', label: 'Ad schedule', placeholder: 'All day, or e.g. Mon–Sat 7:00–19:00' },
    { k: 'search_partners', label: 'Search partners', type: 'toggle', def: false, when: { k: 'type', in: ['search', ''] } },
    { k: 'display_expansion', label: 'Display expansion', type: 'toggle', def: false, when: { k: 'type', in: ['search', ''] } },
  ] },
  { title: 'Keywords', when: { k: 'type', in: ['search', ''] }, fields: [
    { k: 'keyword_mode', label: 'Where do the keywords come from?', type: 'select', options: [{ value: 'suggest', label: 'Suggest keywords for me' }, { value: 'manual', label: 'I will add my own keywords' }, { value: 'both', label: 'Both: mine plus suggestions' }], def: 'suggest' },
    { k: 'match_policy', label: 'Match types', type: 'select', options: ['Phrase and exact (recommended start)', 'Exact only', 'Include broad match as a controlled test'], def: 'Phrase and exact (recommended start)', hint: 'Broad match is only worth testing with conversion-based bidding and solid negatives.' },
    { k: 'seed_keywords', label: 'Your keywords or seeds', type: 'textarea', full: true, placeholder: 'One per line. Use [exact] or "phrase" notation; plain lines are added as phrase.', hint: 'Added to the Keyword Lab when you save.' },
    { k: 'negatives', label: 'Negative keywords you already know', type: 'textarea', full: true, placeholder: 'One per line.' },
    { k: 'brand_terms', label: 'Brand terms', placeholder: 'Kept in their own campaign or excluded.' },
  ] },
  { title:'Merchant Center',when:{k:'type',in:['shopping']},fields:[
    {k:'merchant_id',label:'Linked Merchant Center ID',essential:true},
    {k:'feed_label',label:'Feed label',essential:true},
    {k:'all_products',label:'Use all products in this feed at priority 0',type:'toggle',hint:'Direct Shopping creation requires Manual CPC, a maximum CPC and this selection.'},
  ]},
  { title: 'Image and video assets', when: { k: 'type', in: ['display','pmax','demand_gen'] }, fields: [
    {k:'landscape_id',label:'Landscape image asset ID',hint:'For API builds use existing Google Ads image IDs from this customer.'},
    {k:'square_id',label:'Square image asset ID'},
    {k:'logo_id',label:'Square logo asset ID'},
    { k: 'drive_url', label: 'Google Drive link to the assets', full: true, placeholder: 'https://drive.google.com/drive/folders/…', hint: "The Asset Producer imports the files and checks them against Google's asset specs." },
  ] },
  { title: 'Tracking and notes', fields: [
    { k: 'utm_campaign', label: 'UTM campaign', placeholder: '2026-11_offer_region_leads' },
    { k: 'notes', label: 'Notes for the team', type: 'textarea', full: true },
  ] },
];

export const CAMPAIGN_FIELDS: Record<Platform, SectionDef[]> = { meta: META, google_ads: GADS };
/** Fields of a "copy an existing campaign / ad set / ad" request. */
export const CLONE_KEYS = ['mode', 'source_level', 'source_ref', 'destination', 'include_children', 'changes', 'new_name', 'exclude_ads', 'status_instruction'];

const visible = (w: When | undefined, c: Record<string, any>) => { if (!w) return true; const v = c[w.k] ?? ''; return w.in ? w.in.includes(v) : !(w.not ?? []).includes(v); };
const allFields = (p: Platform) => CAMPAIGN_FIELDS[p].flatMap((s) => s.fields);
export const fieldDefaults = (p: Platform) => Object.fromEntries(allFields(p).filter((f) => f.def !== undefined).map((f) => [f.k, f.def]));

/** What is still missing before the team can start. */
export function missingEssentials(p: Platform, c: Record<string, any>): string[] {
  const present = (key:string) => !!String(c[key] ?? '').trim();
  if (c.mode === 'clone') return [!present('source_ref') && 'Which campaign, ad set or ad to copy', !['changes','new_name','daily_budget','locations','landing_url','exclude_ads'].some(present) && 'What should be different in the copy'].filter(Boolean) as string[];
  return CAMPAIGN_FIELDS[p].filter((s) => visible(s.when, c)).flatMap((s) => s.fields).filter((f) => f.essential && visible(f.when, c) && !present(f.k)).map((f) => f.label);
}

export function campaignStartProblem(p: {id:string;dept:string}, c: {platform:Platform;status:string;archived_at?:string|null}, cfg:Record<string,any>, cap:number) {
  const expected = p.dept === 'meta' ? 'meta' : 'google_ads';
  if (c.platform !== expected) return `This workflow needs a ${expected} brief.`;
  if (c.archived_at) return 'Restore the archived brief before starting work.';
  if (c.status === 'in_progress') return 'The team is already working on this campaign.';
  if (p.id === 'meta-creative') return String(cfg.drive_url ?? '').trim() ? null : 'The asset import needs the Google Drive link in the brief.';
  if (p.id.endsWith('-clone') && cfg.mode !== 'clone') return 'Choose a copy request with a source and changes.';
  if (p.id.endsWith('-build') && cfg.mode === 'clone') return 'Use the copy workflow for a copy request.';
  const missing = missingEssentials(c.platform,cfg);
  if (missing.length) return 'The brief still needs ' + missing.join(', ') + '.';
  if (cfg.daily_budget != null && cfg.daily_budget !== '') {
    if (!/^\d+(\.\d+)?$/.test(String(cfg.daily_budget)) || !Number.isFinite(+cfg.daily_budget) || +cfg.daily_budget <= 0) return 'Enter a positive daily budget.';
    if (cap > 0 && +cfg.daily_budget > cap) return `The daily budget exceeds the workspace limit of ${cap}.`;
  }
  if (cfg.landing_url) {
    const url = URL.parse(cfg.landing_url);
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) return 'Enter a valid website URL for the landing page.';
  }
  for (const day of [cfg.start_date,cfg.end_date]) {
    if (day && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10) !== day))
      return 'Enter valid campaign dates.';
  }
  if (cfg.start_date && cfg.end_date && cfg.end_date < cfg.start_date) return 'End date cannot precede start date.';
  return null;
}

/** Validate values coming from the chat planner; select values are normalised to the catalogue's own spelling. */
export function cleanFields(p: Platform, input: Record<string, unknown>): { ok: Record<string, unknown>; rejected: string[] } {
  const defs = new Map(allFields(p).map((f) => [f.k, f]));
  const ok: Record<string, unknown> = {}; const rejected: string[] = [];
  for (const [k, v] of Object.entries(input)) {
    if (k === 'exclude_ads') {
      const entries = Array.isArray(v) ? v : [v];
      if (entries.length > 100 || entries.some(x => typeof x !== 'string' || !x.trim() || x.length > 240))
        rejected.push('exclude_ads: supply a list of ad names or IDs');
      else ok[k] = [...new Set(entries.map(x => x.trim()))];
      continue;
    }
    if (k === 'status_instruction') {
      if (typeof v === 'string' && /paused|توقف|متوقف|پاز/i.test(v) && !/\b(?:active|activate|publish|resume)\b|فعال کن|منتشر کن/i.test(v))
        ok[k] = 'PAUSED';
      else rejected.push('status_instruction: new entities must stay paused');
      continue;
    }
    if (CLONE_KEYS.includes(k)) { ok[k] = v; continue; }
    const f = defs.get(k);
    if (!f) { rejected.push(`${k}: not a field of this campaign type`); continue; }
    if (f.type === 'select') {
      const opts = (f.options ?? []).map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
      const hit = opts.find((o) => o.value.toLowerCase() === String(v).toLowerCase() || o.label.toLowerCase() === String(v).toLowerCase());
      if (!hit) { rejected.push(`${k}: "${v}" is not one of ${opts.map((o) => o.value).join(' | ')}`); continue; }
      ok[k] = hit.value;
    } else if (f.type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) { rejected.push(`${k}: must be a positive number`); continue; }
      ok[k] = n;
    } else if (f.type === 'toggle') ok[k] = v === true || v === 'true' || v === 'on' || v === 'yes';
    else if (f.type === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) { rejected.push(`${k}: use YYYY-MM-DD`); continue; }
      ok[k] = v;
    } else ok[k] = String(v);
  }
  return { ok, rejected };
}
