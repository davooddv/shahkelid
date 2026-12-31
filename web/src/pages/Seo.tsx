import { tx } from '../i18n';
import { useMemo, useState } from 'react';
import { PenLine, RefreshCw } from 'lucide-react';
import { api, fmt, useApp, useData } from '../api';
import { Button, Callout, Card, DeptMark, Drawer, Empty, Field, Input, LineChart, Loading, Markdown, Seg, Stat, Status, Tabs, Textarea, periods } from '../ui';
import { Cycles, CycleRuns, ManagerReview, ReportList, TeamGrid, WaitingBar } from '../shared';

function Performance() {
  const { ws, go, toast } = useApp();
  const { data: g, error, reload } = useData<any>(`/ws/${ws.id}/gsc`, ['connection', 'metrics']);
  const [view, setView] = useState<'query' | 'page' | 'striking' | 'ctr'>('query');
  const [busy, setBusy] = useState(false);
  const daily = useMemo(() => { const by: Record<string, any> = {}; for (const r of g?.daily ?? []) (by[r.date] ??= { date: r.date })[r.key] = r.value; return Object.values(by) as any[]; }, [g]);
  const rows = useMemo(() => {
    if (!g) return [];
    const dim = view === 'page' ? 'page' : 'query';
    const prev = new Map(g.rows.filter((r: any) => r.period === 'prev28' && r.dim === dim).map((r: any) => [r.key, r]));
    let list = g.rows.filter((r: any) => r.period === 'last28' && r.dim === dim).map((r: any) => ({ ...r, prev: prev.get(r.key) as any }));
    if (view === 'striking') list = list.filter((r: any) => r.position >= 4 && r.position <= 15 && r.impressions >= 20).sort((a: any, b: any) => b.impressions - a.impressions);
    else if (view === 'ctr') list = list.filter((r: any) => r.position <= 8 && r.impressions >= 50 && r.ctr < 0.02).sort((a: any, b: any) => b.impressions - a.impressions);
    else list.sort((a: any, b: any) => b.clicks - a.clicks || b.impressions - a.impressions);
    return list.slice(0, 60);
  }, [g, view]);
  if (error) return <Callout tone="warn" action={<Button onClick={reload}>{tx('Retry')}</Button>}>{error}</Callout>;
  if (!g) return <Loading />;
  const sync = () => { setBusy(true); api(`/ws/${ws.id}/gsc/sync`, { method: 'POST' }).then((r) => { toast(tx`Synced ${r.days} days from Search Console.`); reload(); }).catch((e) => toast(e.message, true)).finally(() => setBusy(false)); };
  if (!g.google.connected) return <Callout tone="warn" action={<Button variant="primary" size="sm" onClick={() => go('/desk/composio')}>{tx('Connect with Composio')}</Button>}>{tx('Connect Search Console to load queries, clicks, impressions and positions for this workspace.')}</Callout>;
  if (!g.site) return <Callout tone="warn" action={<Button size="sm" onClick={() => go('/connections/gsc')}>{tx('Choose property')}</Button>}>{tx('Choose the Search Console property to sync for this workspace.')}</Callout>;
  const warning = g.failed_at && <Callout tone="warn" action={<Button onClick={() => go('/connections/gsc')}>{tx('Check access')}</Button>}>
    {tx('Search Console sync failed ')}{fmt.ago(g.failed_at)}. {daily.length ? tx('Showing the last saved data.') : tx('Verify the selected property and retry.')}
  </Callout>;
  if (!daily.length) return <>{warning}<Empty title={tx('No Search Console data synced yet')} action={<Button variant="primary" icon={<RefreshCw />} busy={busy} onClick={sync}>{tx('Sync now')}</Button>}>{tx('Sync 90 days of daily totals and top queries and pages without using the model.')}</Empty></>;
  const p = periods(daily);
  const ctr = (s: any[]) => { const i = p.sum(s, 'impressions'); return i ? p.sum(s, 'clicks') / i : null; };
  const pos = (s: any[]) => { const i = p.sum(s, 'impressions'); return i ? s.reduce((t, r) => t + (r.position ?? 0) * (r.impressions ?? 0), 0) / i : null; };
  const maxImp = Math.max(1, ...rows.map((r: any) => r.impressions));
  const strip = (k: string) => k.replace(ws.site_url ?? '', '').replace(/^https?:\/\/[^/]+/, '') || '/';
  return <div className="col" style={{ gap: 14 }}>
    {warning}
    <div className="row small muted"><span>{g.site}{tx(', data through ')}{fmt.date(p.through)} (Search Console runs 2–3 days behind)</span><span className="right" /><Button size="sm" icon={<RefreshCw />} busy={busy} onClick={sync}>{tx('Sync now')}</Button></div>
    <div className="card"><div className="stat-strip">
      <Stat label={tx('Clicks, 28 days')} value={fmt.compact(p.sum(p.cur, 'clicks'))} cur={p.sum(p.cur, 'clicks')} prev={p.hasPrev ? p.sum(p.prev, 'clicks') : null} />
      <Stat label={tx('Impressions, 28 days')} value={fmt.compact(p.sum(p.cur, 'impressions'))} cur={p.sum(p.cur, 'impressions')} prev={p.hasPrev ? p.sum(p.prev, 'impressions') : null} />
      <Stat label={tx('Click-through rate')} value={fmt.pct(ctr(p.cur), 2)} cur={ctr(p.cur)} prev={p.hasPrev ? ctr(p.prev) : null} />
      <Stat label={tx('Average position')} value={fmt.n(pos(p.cur), 1)} cur={pos(p.cur)} prev={p.hasPrev ? pos(p.prev) : null} goodWhen="down" />
    </div></div>
    <div className="grid g2">
      <Card title={tx('Clicks per day')} sub={tx('Last 90 days')}><LineChart label={tx('Clicks per day')} data={daily.map((d) => ({ date: d.date, value: d.clicks ?? 0 }))} color="var(--dept)" /></Card>
      <Card title={tx('Impressions per day')} sub={tx('Last 90 days')}><LineChart label={tx('Impressions per day')} data={daily.map((d) => ({ date: d.date, value: d.impressions ?? 0 }))} color="var(--dept-2)" format={fmt.compact} /></Card>
    </div>
    <Card pad={false} title={tx('Where the clicks come from')} sub={tx('Last 28 days against the 28 days before')}
      actions={<Seg value={view} onChange={setView} options={[{ value: 'query', label: tx('Queries') }, { value: 'page', label: tx('Pages') }, { value: 'striking', label: tx('Striking distance') }, { value: 'ctr', label: tx('Low CTR') }]} />}>
      {(view === 'striking' || view === 'ctr') && <div className="small muted" style={{ padding: '10px 18px 0' }}>{view === 'striking' ? tx('Queries ranking 4–15 with real demand: the cheapest clicks to win.') : tx('Queries on page one that earn under 2% CTR: usually a title or meta description problem.')}</div>}
      {rows.length === 0 ? <Empty title={tx('Nothing matches this view')}>{tx('No query or page meets this view\'s conditions in the last 28 days.')}</Empty> : <div className="table-wrap"><table className="table">
        <thead><tr><th>{view === 'page' ? tx('Page') : tx('Query')}</th><th className="r">{tx('Clicks')}</th><th className="r">{tx('Change')}</th><th>{tx('Impressions')}</th><th className="r">CTR</th><th className="r">{tx('Position')}</th></tr></thead>
        <tbody>{rows.map((r: any) => { const d = r.prev ? r.clicks - r.prev.clicks : null; return <tr key={r.key}>
          <td style={{ maxWidth: 420 }} className="truncate" title={r.key}>{view === 'page' ? strip(r.key) : r.key}</td>
          <td className="r num">{fmt.n(r.clicks)}</td>
          <td className="r num small"><span className={`delta ${d == null || d === 0 ? 'flat' : d > 0 ? 'up' : 'down'}`}>{d == null ? 'new' : d > 0 ? `+${fmt.n(d)}` : fmt.n(d)}</span></td>
          <td className="bar-cell num"><i style={{ width: `${(r.impressions / maxImp) * 100}%` }} /><span>{fmt.n(r.impressions)}</span></td>
          <td className="r num">{fmt.pct(r.ctr, 1)}</td><td className="r num">{fmt.n(r.position, 1)}</td></tr>; })}</tbody>
      </table></div>}
    </Card>
  </div>;
}

function ContentDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { toast } = useApp();
  const { data, reload } = useData<any>(`/content/${id}`, ['content']);
  if (!data) return <Drawer title={tx('Content')} onClose={onClose}><Loading /></Drawer>;
  const m = data.meta ?? {};
  const set = (status: string) => api(`/content/${id}`, { method: 'PUT', body: { status } }).then(() => { toast(status === 'published' ? tx('Marked as published.') : tx('Sent back: marked as needing a rewrite.')); reload(); }).catch((e) => toast(e.message, true));
  return <Drawer wide onClose={onClose} title={data.title} intro={data.kind === 'brief' ? tx('The plan for one article: what it must answer, and the facts to use.') : tx('One article as the team wrote it. Nothing is published from here: copy it to your website, then mark it as published.')} sub={<span className="row wrap"><Status value={data.status} /><span>{data.kind === 'brief' ? tx('Content brief') : tx('Article')}</span>{data.target_keyword && <span>· {data.target_keyword}</span>}{data.score != null && <span className="badge">{tx('QA ')}{Math.round(data.score)}/100</span>}</span>}
    foot={<><Button onClick={() => navigator.clipboard.writeText(data.markdown).then(() => toast(tx('The text was copied.')))}>{tx('Copy the text')}</Button>
      {data.kind === 'article' && <><Button onClick={() => set('needs_rewrite')}>{tx('Send back')}</Button><Button variant="primary" onClick={() => set('published')}>{tx('Mark as published')}</Button></>}</>}>
    {data.kind === 'article' && <dl className="kv">
      <dt>{tx('Title tag')}</dt><dd>{m.meta_title ?? '–'}{m.meta_title && <span className="muted"> ({m.meta_title.length}{tx(' chars)')}</span>}</dd>
      <dt>{tx('Meta description')}</dt><dd>{m.meta_description ?? '–'}{m.meta_description && <span className="muted"> ({m.meta_description.length}{tx(' chars)')}</span>}</dd>
      <dt>{tx('Slug')}</dt><dd className="mono">{data.slug ?? '–'}</dd>{m.word_count && <><dt>{tx('Length')}</dt><dd>{fmt.n(m.word_count)}{tx(' words')}</dd></>}
      {m.file_path && <><dt>{tx('File')}</dt><dd className="mono">{m.file_path}</dd></>}</dl>}
    {m.confirm_items?.length > 0 && <Callout tone="warn"><b>{tx('To confirm with the business before publishing:')}</b><ul style={{ margin: '4px 0 0', paddingInlineStart: 18 }}>{m.confirm_items.map((c: string, i: number) => <li key={i}>{c}</li>)}</ul></Callout>}
    <Markdown text={data.markdown} />
    {m.schema_jsonld && <details><summary style={{ cursor: 'pointer', fontWeight: 600 }}>{tx('Structured data (JSON-LD)')}</summary><pre className="mono" style={{ whiteSpace: 'pre-wrap' }}>{m.schema_jsonld}</pre></details>}
  </Drawer>;
}
function Content() {
  const { ws, toast, go } = useApp();
  const { data } = useData<any[]>(`/ws/${ws.id}/content`, ['content']);
  const [open, setOpen] = useState<string | null>(null);
  const [form, setForm] = useState(false);
  const [topic, setTopic] = useState(''); const [keyword, setKeyword] = useState(''); const [notes, setNotes] = useState('');
  const start = () => api(`/ws/${ws.id}/pipelines/seo-content/run`, { body: { params: { ...(topic ? { topic } : {}), ...(keyword ? { primary_keyword: keyword } : {}) }, instruction: notes || undefined } })
    .then(() => { toast(tx('Article production started: strategist → writer → editor → Head of SEO.')); setForm(false); setTopic(''); setKeyword(''); setNotes(''); }).catch((e) => toast(e.message, true));
  if (!data) return <Loading />;
  return <>
    <Card pad={false} title={tx('Content library')} actions={<div className="row wrap"><Button size="sm" variant="ghost" onClick={() => setForm(true)}>{tx('Manual brief')}</Button><Button variant="primary" icon={<PenLine />} onClick={() => go('/desk/new/article')}>{tx('Request an article in chat')}</Button></div>}>
      {data.length === 0 ? <Empty title={tx('No drafts yet')}>{tx('Finished drafts appear here for review.')}</Empty> :
        <div className="table-wrap"><table className="table"><thead><tr><th>{tx('Title')}</th><th>{tx('Type')}</th><th>{tx('Target keyword')}</th><th>{tx('Status')}</th><th className="r">{tx('QA')}</th><th className="r">{tx('Updated')}</th></tr></thead>
          <tbody>{data.map((c) => <tr key={c.id} className="click" onClick={() => setOpen(c.id)}><td style={{ fontWeight: 600, maxWidth: 380 }} className="truncate">{c.title}</td><td className="small">{c.kind === 'brief' ? tx('Brief') : tx('Article')}</td><td className="small dim">{c.target_keyword ?? '–'}</td><td><Status value={c.status} /></td><td className="r num">{c.score != null ? Math.round(c.score) : '–'}</td><td className="r small muted">{fmt.ago(c.updated_at)}</td></tr>)}</tbody></table></div>}
    </Card>
    {open && <ContentDrawer id={open} onClose={() => setOpen(null)} />}
    {form && <Drawer title={tx('New article')} sub={tx('Leave the topic blank and the strategist chooses the best opportunity from your data.')} onClose={() => setForm(false)} foot={<><Button onClick={() => setForm(false)}>{tx('Cancel')}</Button><Button variant="primary" onClick={start}>{tx('Start production')}</Button></>}>
      <div className="form-grid">
        <Field label={tx('Topic (optional)')} full><Input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder={tx('e.g. Product A vs product B: how to choose')} /></Field>
        <Field label={tx('Primary keyword (optional)')} full><Input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder={tx('e.g. product name cost city')} /></Field>
        <Field label={tx('Anything the team should know')} full><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={tx('Angle, audience, what to include or avoid.')} /></Field>
      </div>
    </Drawer>}
  </>;
}

export default function Seo() {
  const { route, go, ws } = useApp();
  const tab = route[1] ?? 'overview';
  return <div className="page" data-dept="seo">
    <div className="page-head dept"><DeptMark dept="seo" size="lg" /><div className="grow"><h1>SEO</h1>
      <div className="sub">{tx('Search performance, page recommendations and drafts.')}</div></div>
      <Button variant="primary" onClick={() => go('/desk/new/seo')}>{tx('Find my best opportunity')}</Button></div>
    <WaitingBar dept="seo" />
    <Tabs value={tab} onChange={(t) => go(`/seo/${t}`)} tabs={[{ id: 'overview', label: tx('Overview') }, { id: 'reports', label: tx('Audits and research') }, { id: 'content', label: tx('Content') }, { id: 'team', label: tx('Team') }]} />
    {tab === 'overview' && <><ManagerReview dept="seo" /><Performance /><details><summary>{tx('Recent work and manual runs')}</summary><div className="col" style={{ gap: 10 }}><Cycles dept="seo" /><div className="card"><CycleRuns dept="seo" limit={6} /></div></div></details></>}
    {tab === 'reports' && <div className="card"><ReportList path={`/ws/${ws.id}/reports?dept=seo`} empty={tx('Ask the team to check your SEO, and the audit and research they produce will be listed here.')} /></div>}
    {tab === 'content' && <Content />}
    {tab === 'team' && <TeamGrid dept="seo" />}
  </div>;
}
