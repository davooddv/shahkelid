// Cards for Connections and Settings: the owner's phone (Telegram), the model plan, and what keeps the panel running.
// Each reads one route. A panel that has not been restarted since an update answers those routes with "not found";
// the card then says so calmly and shows nothing else.
import { tx } from '../i18n';
import { useEffect, useState, type ReactNode } from 'react';
import { api, fmt, useApp, useData } from '../api';
import { Button, Callout, Card, ConfirmButton, Field, Input, Loading, Select, Toggle } from '../ui';

const RESTART = 'This appears after the panel is restarted: run stop.cmd, then start.cmd.';
const plural = (n: number, one: string, many: string) => `${n} ${tx(n === 1 ? one : many)}`;
const usd = (v: number) => `US$${v.toFixed(2)}`;

/** One numbered step of a set-up flow: what to do, and the single control that does it. */
function Step({ n, state, title, children }: { n: number; state: 'done' | 'now' | 'later'; title: ReactNode; children?: ReactNode }) {
  return <li className={state}><span className="n" aria-hidden>{n}</span><div className="col" style={{ gap: 8 }}><div><b>{tx('Step ')}{n}.</b> {title}{state === 'done' && <span className="badge good" style={{ marginInlineStart: 10 }}>{tx('Done')}</span>}</div>{state !== 'later' && children}</div></li>;
}
/** A switch with its state said in words beside it. */
function Switch({ on, onChange, label, children, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; children: ReactNode; disabled?: boolean }) {
  return <div className="row" style={{ alignItems: 'flex-start', gap: 10, opacity: disabled ? 0.55 : 1 }}><Toggle on={on} onChange={(v) => !disabled && onChange(v)} label={label} /><span className="small">{children}</span></div>;
}

// ───────────────────────── Connections: the owner's phone
export function PhoneCard() {
  const { toast } = useApp();
  const { data, error, reload } = useData<any>('/telegram');
  const [st, setSt] = useState<any>(null);
  const [token, setToken] = useState(''); const [busy, setBusy] = useState(''); const [problem, setProblem] = useState('');
  const [time, setTime] = useState('');
  useEffect(() => { if (data) { setSt(data); setTime(data.digest_time); } }, [data]);
  const call = (tag: string, path: string, method: string, body?: unknown, ok?: string) => { setBusy(tag); setProblem('');
    return api(path, { method, body }).then((r) => { setSt(r); if (r?.digest_time) setTime(r.digest_time); if (ok) toast(ok); return r; }).catch((e) => { setProblem(e.message); reload(); }).finally(() => setBusy('')); };
  const pref = (patch: Record<string, unknown>, ok: string) => call('pref', '/telegram/prefs', 'PUT', patch, ok);
  const title = tx('Your phone (Telegram)');
  const sub = tx('Get the morning digest on your phone, and approve low-risk changes there. It is off until you link a bot of your own.');
  if (error && !st) return <Card title={title} sub={sub}><Callout>{tx(RESTART)}</Callout></Card>;
  if (!st) return <Card title={title} sub={sub}><Loading rows={3} /></Card>;
  const linked = st.state === 'linked'; const on = linked && !st.paused;
  const state = !linked ? (st.state === 'token_saved' ? <span className="badge warn">{tx('Token saved, not linked yet. Nothing is sent.')}</span> : <span className="badge">{tx('Not set up. Nothing is sent.')}</span>)
    : on ? <span className="badge good">{tx('On. Linked to ')}{st.chat_name}.</span> : <span className="badge warn">{tx('Paused. Linked to ')}{st.chat_name}{tx(', nothing is sent.')}</span>;
  return <Card title={title} sub={sub} actions={state}>
    <div className="col" style={{ gap: 16 }}>
      {problem && <Callout tone="bad">{problem}</Callout>}
      {!linked && <ol className="setup-steps">
        <Step n={1} state={st.state === 'token_saved' ? 'done' : 'now'} title={<>{tx('In Telegram, talk to ')}<b>@BotFather</b>{tx(', send ')}<span className="mono">/newbot</span>{tx(', and copy the token it gives you.')}</>} />
        <Step n={2} state={st.state === 'token_saved' ? 'done' : 'now'} title={tx('Paste the token here and press Save.')}>
          {st.state === 'token_saved' ? <div className="small dim">{tx('The bot was found: ')}<b>@{st.bot_username}</b>. <button className="linkish" onClick={() => call('unlink', '/telegram', 'DELETE', undefined, tx('Token removed.'))}>{tx('Use a different token')}</button></div>
            : <div className="row wrap" style={{ alignItems: 'flex-end', gap: 10 }}><Field label={tx('Bot token')}><Input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder={tx('Paste the token from @BotFather')} style={{ minWidth: 300 }} /></Field>
              <Button variant="primary" busy={busy === 'token'} disabled={!token.trim()} onClick={() => call('token', '/telegram/token', 'PUT', { token }, tx('Token saved. The bot was found.')).then((r) => r && setToken(''))}>{tx('Save')}</Button></div>}
        </Step>
        <Step n={3} state={st.state === 'token_saved' ? 'now' : 'later'} title={<>{tx('Open your bot')}{st.bot_username ? <> (<b>@{st.bot_username}</b>)</> : ''}{tx(' in Telegram and send it ')}<span className="mono">/start</span>{tx('. Then press Link.')}</>}>
          <div><Button variant="primary" busy={busy === 'link'} onClick={() => call('link', '/telegram/link', 'POST', undefined).then((r) => r && toast(r.test_delivered ? tx`Linked to ${r.chat_name}. A test message was sent to your phone.` : tx`Linked to ${r.chat_name}, but the test message was not delivered.`, !r.test_delivered))}>{tx('Link')}</Button></div>
        </Step>
      </ol>}
      {linked && <>
        <dl className="kv">
          <dt>{tx('Linked to')}</dt><dd>{st.chat_name}{tx(', through the bot @')}{st.bot_username}{st.linked_at ? <span className="muted">{tx(' since ')}{fmt.date(st.linked_at)}</span> : null}</dd>
          <dt>{tx('Sending')}</dt><dd><Switch on={!st.paused} label={tx('Send messages to Telegram')} onChange={(v) => pref({ paused: !v }, v ? tx('Sending is on.') : tx('Paused. Nothing is sent until you switch it on.'))}>{st.paused ? <><b>{tx('Paused.')}</b>{tx(' Nothing is sent. The link is kept.')}</> : <><b>{tx('On.')}</b>{tx(' Messages go to your phone.')}</>}</Switch></dd>
          <dt>{tx('Morning digest')}</dt><dd><div className="col" style={{ gap: 8 }}>
            <Switch on={st.digest_on} disabled={st.paused} label={tx('Morning digest')} onChange={(v) => pref({ digest_on: v }, v ? tx('The morning digest is on.') : tx('The morning digest is off.'))}>{st.digest_on ? <><b>{tx('On.')}</b>{tx(' Done, Stuck and Needs you, once a day.')}</> : <><b>{tx('Off.')}</b>{tx(' No daily message.')}</>}</Switch>
            <div className="row wrap small" style={{ gap: 8 }}><span>{tx('Sent at')}</span><Input type="time" value={time} style={{ width: 128 }} aria-label={tx('Time of the morning digest')} onChange={(e) => setTime(e.target.value)} onBlur={() => time && time !== st.digest_time && pref({ digest_time: time }, tx`The digest will be sent at ${time}.`)} /><span className="muted">{tx('this computer\'s time. If the computer is off then, it is sent when it is next on.')}</span></div>
            <Switch on={st.quiet_line} disabled={st.paused || !st.digest_on} label={tx('Send one line on a day with nothing new')} onChange={(v) => pref({ quiet_line: v }, tx('Saved.'))}>{st.quiet_line ? tx('On a day with nothing new, one line is sent.') : tx('On a day with nothing new, nothing is sent.')}</Switch>
          </div></dd>
          <dt>{tx('Alerts')}</dt><dd><Switch on={st.alerts_on} disabled={st.paused} label={tx('Alerts')} onChange={(v) => pref({ alerts_on: v }, v ? tx('Alerts are on.') : tx('Alerts are off.'))}>{st.alerts_on ? <><b>{tx('On.')}</b>{tx(' A message when a change starts waiting for your approval or a cycle fails. At most one message every 10 minutes.')}</> : <><b>{tx('Off.')}</b>{tx(' No message between digests.')}</>}</Switch></dd>
          <dt>{tx('Last message')}</dt><dd>{st.last_sent ? <>{st.last_sent.preview}<div className="tiny muted" style={{ marginTop: 3 }}><span className={`risk-dot ${st.last_sent.ok ? 'low' : 'high'}`} style={{ marginInlineEnd: 7, verticalAlign: 'middle' }} />{st.last_sent.ok ? tx('Delivered') : tx('Not delivered')}, {fmt.dateTime(st.last_sent.at)}</div></> : <span className="muted">{tx('None yet. The first one is listed here with its time and whether it arrived.')}</span>}</dd>
          <dt>{tx('Last problem')}</dt><dd>{st.last_error ? <>{st.last_error.text}<div className="tiny muted" style={{ marginTop: 3 }}>{fmt.dateTime(st.last_error.at)}</div></> : <span className="muted">{tx('None.')}</span>}</dd>
        </dl>
        <div className="row wrap"><Button busy={busy === 'test'} disabled={st.paused} onClick={() => call('test', '/telegram/test', 'POST', undefined, tx('Test sent. Check your phone.'))}>{tx('Send a test')}</Button>
          <span className="right" /><ConfirmButton text={tx('Unlink')} label={tx('Stop sending and delete the bot token from this computer')} confirmLabel={tx('Yes, unlink')} onConfirm={() => call('unlink', '/telegram', 'DELETE', undefined, tx('Unlinked. Nothing is sent to Telegram any more.'))} /></div>
        <div className="small dim">{tx('On the phone you can press ')}<b>Approve</b>{tx(' or ')}<b>Not this one</b>{tx(' under a low-risk change. Approving does not apply it: the change moves to Approved here, where you apply it. Medium and high-risk changes are decided in the panel only. Commands: /digest, /status, /pause, /resume.')}</div>
      </>}
      <div className="small muted">{tx('What goes to Telegram\'s servers: the titles of reports and changes, the team, the risk, and one sentence on what a change should do. Never passwords, file locations, account numbers or the full detail of a change. Unlink stops it and deletes the token from this computer.')}</div>
    </div>
  </Card>;
}

// ───────────────────────── Connections: video (agents watch video ads)
const VIDEO_PARTS: [string, string][] = [['download', 'Video files'], ['frames', 'Frames'], ['page_links', 'Page links'], ['speech_to_text', 'Speech-to-text']];
export function VideoCard() {
  const { ws } = useApp();
  const { data, error } = useData<any>('/video/status');
  const [url, setUrl] = useState(''); const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<any>(null); const [problem, setProblem] = useState('');
  const title = tx('Video');
  const sub = tx('Lets the ad strategists and researchers watch video ads: frames, one contact sheet, and the spoken words where speech-to-text is on.');
  if (error && !data) return <Card title={title} sub={sub}><Callout>{tx(RESTART)}</Callout></Card>;
  if (!data) return <Card title={title} sub={sub}><Loading rows={3} /></Card>;
  const watch = () => { setBusy(true); setProblem(''); setRes(null);
    api(`/ws/${ws.id}/video/watch`, { body: { url: url.trim() } }).then(setRes).catch((e) => setProblem(e.message)).finally(() => setBusy(false)); };
  return <Card title={title} sub={sub}>
    <div className="col" style={{ gap: 14 }}>
      <dl className="kv video-parts">{VIDEO_PARTS.map(([k, label]) => <div key={k} style={{ display: 'contents' }}>
        <dt><span className={`risk-dot ${data[k]?.on ? 'low' : 'high'}`} style={{ marginInlineEnd: 8, verticalAlign: 'middle' }} />{tx(label)}</dt>
        <dd>{data[k]?.on ? data[k].line : <><b>{tx('Off.')}</b> {String(data[k]?.line ?? '').replace(/^Off[.:]\s*/, '')}</>}</dd></div>)}</dl>
      <div className="row wrap" style={{ alignItems: 'flex-end', gap: 10 }}>
        <Field label={tx('Try a video link')}><Input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && url.trim() && !busy && watch()} placeholder="https://…mp4, an Ad Library video link, or a YouTube link" style={{ minWidth: 320 }} /></Field>
        <Button variant="primary" busy={busy} disabled={!url.trim()} onClick={watch}>{tx('Watch')}</Button>
      </div>
      {busy && <div className="small muted">{tx('Downloading and taking frames. A large file can take a few minutes.')}</div>}
      {problem && <Callout tone="bad">{problem}</Callout>}
      {res && <div className="col" style={{ gap: 10 }}>
        {res.status !== 'watched' ? <Callout tone="warn">{res.limits.join(' ')}{res.next_steps?.length ? <div className="small" style={{ marginTop: 6 }}>{res.next_steps[0]}</div> : null}</Callout> : <>
          <div className="small">{res.duration_s != null ? `${fmt.n(res.duration_s, 1)} s` : tx('Length unknown')}, {res.width}×{res.height}{res.orientation ? ` (${res.orientation})` : ''}, {res.has_audio ? tx('with sound') : tx('no sound')}, {plural(res.frames.length, 'frame', 'frames')}{res.cached ? <span className="muted"> (watched before; not downloaded again)</span> : null}</div>
          {res.contact_sheet_url && <a href={res.contact_sheet_url} target="_blank" rel="noopener" className="video-sheet"><img src={res.contact_sheet_url} alt={tx('Contact sheet: the video\'s frames in time order')} /></a>}
          <div><div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>{tx('Spoken words')}</div>
            {res.transcript ? <pre className="video-transcript">{res.transcript}</pre> : <div className="small muted">{tx('None. ')}{res.transcript_reason}</div>}</div>
          {res.limits.length > 0 && <div className="small muted">{res.limits.join(' ')}</div>}
        </>}
      </div>}
    </div>
  </Card>;
}

export function ModelPlanCard() {
  const { ws, toast, reloadBoot } = useApp();
  const { data, error, reload } = useData<any>(`/ws/${ws.id}/model-plan`, ['run', 'pipeline']);
  const [busy, setBusy] = useState('');
  const title = tx('Model plan'); const sub = tx('Which Claude model each agent runs on. Choose one; it applies from the next job. A model you set by hand on an agent always wins.');
  if (error && !data) return <Card title={title} sub={sub}><Callout>{tx(RESTART)}</Callout></Card>;
  if (!data) return <Card title={title} sub={sub}><Loading rows={3} /></Card>;
  const choose = (id: string, name: string) => { setBusy(id); api(`/workspaces/${ws.id}`, { method: 'PUT', body: { settings: { model_plan: id } } }).then(() => { toast(tx`Model plan: ${tx(name)}. It applies from the next job.`); reload(); return reloadBoot(); }).catch((e) => toast(e.message, true)).finally(() => setBusy('')); };
  const c = data.costs; const range = tx`${fmt.date(c.from)} to ${fmt.date(c.to)}`;
  return <Card pad={false} title={title} sub={sub}>
    <div className="rows">{data.plans.map((p: any) => <div key={p.id} className="lrow" style={{ alignItems: 'flex-start' }}>
      <div className="grow"><div className="title">{tx(p.name)}</div><div className="small dim" style={{ marginTop: 3, maxWidth: '78ch' }}>{tx(p.line)}</div></div>
      {data.plan === p.id ? <span className="badge good">{tx('In use')}</span> : <Button size="sm" busy={busy === p.id} disabled={!!busy} onClick={() => choose(p.id, p.name)}>{tx('Use this')}</Button>}
    </div>)}</div>
    <div className="card-body col" style={{ gap: 10, borderTop: '1px solid var(--line)' }}>
      {data.default_model && <Callout>{tx('A model is also set by hand for this project (the card below). Under Best everywhere it is used by every agent; under the other two plans it only replaces the strongest model.')}</Callout>}
      <h3>{tx('What cycles cost here, measured')}</h3>
      {c.cycles === 0 ? <div className="small muted">{tx('No cycle finished between ')}{range}{tx(', so there is nothing measured yet. The average cost of a cycle, and where it went, appear here after the first one finishes.')}</div> : <>
        <dl className="kv">
          <dt>{tx('Period')}</dt><dd>{range}{tx(' (the last 30 days)')}</dd>
          <dt>{tx('Average per cycle')}</dt><dd><b>{usd(c.avg_cycle_usd)}</b>{tx(' of usage, over ')}{plural(c.cycles, tx('finished cycle'), tx('finished cycles'))}{c.cycles_without_cost > 0 ? tx`; ${plural(c.cycles_without_cost, tx('more cycle has'), tx('more cycles have'))} no recorded cost` : ''}</dd>
          <dt>{tx('Where it went')}</dt><dd>{c.groups.map((g: any) => <div key={g.id} className="row" style={{ gap: 10 }}><span className="num" style={{ width: 44, textAlign: 'end' }}>{Math.round(g.share * 100)}%</span><span>{tx(g.label)}</span><span className="muted num">{usd(g.usd)}</span></div>)}</dd>
        </dl>
        <div className="small muted">{tx('These are measured figures from this workspace\'s own jobs')}{c.runs_without_cost > 0 ? tx` (${c.runs_without_cost} jobs with no recorded cost left out)` : ''}{tx('. The panel does not estimate what another plan would cost; change the plan and compare the next 30 days.')}</div>
      </>}
    </div>
  </Card>;
}

// ───────────────────────── Settings: keeps running
export function KeepsRunningCard() {
  const { ws, toast, go } = useApp();
  const { data, error, reload } = useData<any>(`/ws/${ws.id}/keeps-running`, ['pipeline']);
  const [busy, setBusy] = useState(false);
  const title = tx('Keeps running');
  const sub = tx('Cycles run only while this computer is on and signed in. A closed laptop runs nothing. When it is next on, the cycles it missed are started, at most two at a time.');
  if (error && !data) return <Card title={title} sub={sub}><Callout>{tx(RESTART)}</Callout></Card>;
  if (!data) return <Card title={title} sub={sub}><Loading rows={3} /></Card>;
  const flip = (on: boolean) => { setBusy(true); api('/autostart', { body: { on } }).then(() => { toast(on ? tx('The panel now starts when you sign in to Windows.') : tx('The panel no longer starts with Windows.')); reload(); }).catch((e) => toast(e.message, true)).finally(() => setBusy(false)); };
  const caught: any[] = data.caught_up ?? []; const left: any[] = data.left ?? [];
  return <Card title={title} sub={sub}>
    <dl className="kv">
      <dt>{tx('Start with Windows')}</dt><dd>{!data.windows ? <span className="muted">{tx('Only set up for Windows.')}</span>
        : <Switch on={!!data.autostart} disabled={busy} label={tx('Start the panel when I sign in to Windows')} onChange={flip}>{data.autostart ? <><b>{tx('On.')}</b>{tx(' The panel starts by itself in the background when you sign in to Windows. No window has to stay open.')}</> : <><b>{tx('Off.')}</b>{tx(' You start the panel yourself with start.cmd.')}</>}</Switch>}</dd>
      <dt>{tx('Panel started')}</dt><dd>{data.started_at ? <>{fmt.dateTime(data.started_at)} <span className="muted">({fmt.ago(data.started_at)})</span>{data.woke_at ? <span className="muted">{tx('; the computer last woke from sleep ')}{fmt.ago(data.woke_at)}</span> : null}</> : <span className="muted">{tx('Not recorded yet.')}</span>}</dd>
      <dt>{tx('Schedules')}</dt><dd>{data.schedules.on}{tx(' on, ')}{data.schedules.off}{tx(' off. ')}<button className="linkish" onClick={() => go('/team')}>{tx('Change them in Team and schedules')}</button></dd>
      <dt>{tx('Caught up')}</dt><dd>{caught.length === 0 && left.length === 0 ? <span className="muted">{tx('Nothing was missed since the panel started. A cycle whose time passed while the computer was off is listed here when it is started late.')}</span> : <div className="col" style={{ gap: 4 }}>
        {caught.map((x, i) => <div key={i}>{x.name}{tx(': planned for ')}{fmt.dateTime(x.planned_for)}{tx(', started late at ')}{fmt.dateTime(x.started_at)}</div>)}
        {left.map((x, i) => <div key={`l${i}`} className="muted">{x.name}{tx(': planned for ')}{fmt.dateTime(x.planned_for)}{tx(', not started because ')}{x.why}{tx('. It runs at its next normal time.')}</div>)}
      </div>}</dd>
    </dl>
  </Card>;
}
