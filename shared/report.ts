// Shapes shared by the report collector, the panel and the Reporting agent.
export type RefreshSource = 'meta' | 'google_ads' | 'gsc';
/** access: sign in again. busy: the platform asked to slow down. network: no answer. unsupported: this connection has no daily figures. */
export type RefreshProblem = 'access' | 'busy' | 'network' | 'unsupported' | 'unreadable';
export type SourceStatus = { source: RefreshSource; connected: boolean; selected: boolean; running: boolean; /** The slower read of single ads, after the campaign figures. */ ads_running: boolean; ok_at: string | null; tried_at: string | null;
  through: string | null; problem: RefreshProblem | null; currency: string | null };
export type ReportAd = { id: string; name: string; channel: 'meta' | 'google_ads'; state: string; campaign: string; campaignId: string; goal: string; event: string; currency: string | null;
  spend: number; impressions: number | null; clicks: number | null; results: number | null; preview: string | null; copy: string | null; period: string; at: string;
  /** Ad set or ad group. */ group?: string;
  /** One entry per day with delivery: day, spend, impressions, clicks, results. Absent when the platform gave only one total. */
  days?: [string, number, number, number, number | null][] };
/** The unbroken stretch of days for which single ads were read. */
export type AdCoverage = Partial<Record<'meta' | 'google_ads', { from: string; to: string }>>;
export type Briefing = { id: string; title: string; brief: string; created_at: string; period: { start: string; end: string; days: number } | null };
/** One line about a business for the Director's opening screen. */
export type Glance = { days: number; end: string; currency: string; spend: number | null; metric: 'leads' | 'results' | 'organic' | 'sales' | 'revenue' | 'roas' | 'cpl' | null;
  value: number | null; change: number | null };
export type RefreshStatus = { auto: boolean; sources: SourceStatus[] };
