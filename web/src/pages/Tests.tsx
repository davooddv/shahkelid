import { isPersian, tx } from '../i18n';
import { Fragment, useState } from 'react';
import { ChevronDown, ChevronRight, Play } from 'lucide-react';
import { api, fmt, useApp, useData } from '../api';
import { Avatar, Callout, Card, ConfirmButton, DeptChip, Empty, Loading, USES_PLAN, agentName } from '../ui';
import { RunDrawer } from '../shared';

const plural = (n: number, one: string, many: string) => `${n} ${tx(n === 1 ? one : many)}`;
const usd = (v: number) => `US$${v.toFixed(2)}`;
/** "5 of 6 passed, 14 Nov", or that the tests have never been run. */
const lastResult = (a: any) => (a.ran === 0 ? tx('Never run') : tx`${a.passed} of ${a.tests} passed, ${fmt.day(a.last_at)}${a.tests > a.ran ? ` (${plural(a.tests - a.ran, 'test', 'tests')} never run)` : ''}`);

/** One test of one agent: what it guards against, each check with what decided it, and the job behind it. */
function TestCase({ c, costLine, onRun, onOpenRun }: { c: any; costLine: string; onRun: () => void; onOpenRun: (id: string) => void }) {
  const [answer, setAnswer] = useState<string | null>(null); const [show, setShow] = useState(false);
  const { toast } = useApp();
  const r = c.last;
  const toggleAnswer = () => { if (show) return setShow(false); setShow(true); if (answer == null && r) api(`/tests/results/${r.id}`).then((x) => setAnswer(x.answer || tx('The agent gave no final answer.'))).catch((e) => { toast(e.message, true); setShow(false); }); };
  return <div className="test-case">
    <div className="row wrap" style={{ gap: 10, alignItems: 'baseline' }}>
      <span className="title">{c.title}</span>
      {c.running ? <span className="badge info live">{tx('Running now')}</span> : !r ? <span className="badge">{tx('Never run')}</span> : c.stale ? <span className="badge warn">{tx('Test or instructions changed · rerun needed')}</span> : <span className={`badge ${r.passed ? 'good' : 'bad'}`}>{r.passed ? tx('Passed') : tx('Did not pass')}, {fmt.day(r.created_at)}</span>}
      <span className="right" />
      <ConfirmButton calm icon={<Play />} text={tx('Run this test')} disabled={c.running} label={tx`Run this one test. ${USES_PLAN} Nothing is sent or changed.`} confirmLabel={tx`Yes, run 1 test${costLine}`} onConfirm={onRun} />
    </div>
    <p className="small dim" style={{ maxWidth: '82ch' }}>{tx('Guards against: ')}{c.why}</p>
    {r?.error && <Callout tone="bad">{tx('The test did not finish: ')}{tx(r.error)}{tx(' The checks below were judged on what the agent had done by then.')}</Callout>}
    <ul className="test-checks">{c.checks.map((k: any, i: number) => { const res = c.stale ? null : r?.checks?.[i];
      return <li key={i}><span className={`risk-dot ${!res ? '' : res.passed ? 'low' : 'high'}`} aria-hidden /><div className="grow">
        <div className="small"><span className="sr-only">{!res ? tx('Not run: ') : res.passed ? tx('Passed: ') : tx('Did not pass: ')}</span>{k.label}{k.judge && <span className="muted"> (judged by a second model: an opinion, not a fixed check)</span>}</div>
        {res && <div className="tiny muted evidence">{res.evidence}</div>}</div></li>; })}</ul>
    {r && <div className="row wrap tiny muted" style={{ gap: 14 }}>
      <span>{tx('Run ')}{fmt.dateTime(r.created_at)}{r.cost_usd != null ? tx`, ${usd(r.cost_usd)} of usage` : ''}</span>
      {r.run_id && <button className="linkish" onClick={() => onOpenRun(r.run_id)}>{tx('See everything the agent did')}</button>}
      <button className="linkish" aria-expanded={show} onClick={toggleAnswer}>{show ? tx('Hide its answer') : tx('Show its answer')}</button></div>}
    {show && <div className="answer">{answer ?? tx('Loading…')}</div>}
  </div>;
}

/** The Tests view of Team and schedules: every agent's tests, the last result of each, and a button to run them. */
export function Tests({ openAgent, onOpenAgent }: { openAgent?: string; onOpenAgent: (id: string | null) => void }) {
  const { boot, ws, toast } = useApp();
  const { data, error, reload } = useData<any>(`/ws/${ws.id}/tests`, ['test']);
  const [run, setRun] = useState<string | null>(null);
  const fa = isPersian();
  const title = fa ? 'آزمون‌های تمرینی' : 'Practice tests';
  const sub = fa ? 'هر آزمون از مدل انتخاب‌شده و سهمیهٔ آن استفاده می‌کند. ابزار تبلیغاتی واقعی در دسترس نیست.' : 'Practice runs use the selected model and count toward usage. Live ad tools are disabled.';
  if (error && !data) return <Card title={title} sub={sub}><Callout>{tx('Tests appear here after the panel is restarted: run stop.cmd, then start.cmd.')}</Callout></Card>;
  if (!data) return <Card title={title} sub={sub}><Loading rows={4} /></Card>;
  const agents: any[] = data.agents ?? [];
  // Measured only: the average of what earlier tests here cost. Nothing is said before there is one.
  const costLine = data.avg_cost_usd != null ? ` (${usd(data.avg_cost_usd)} each so far)` : '';
  const start = (path: string, body: unknown, said: string) => api(path, { body }).then(() => { toast(said); reload(); }).catch((e) => toast(e.message, true));
  const depts = boot.departments.filter((d) => agents.some((a) => a.dept === d.id));
  return <>
    {data.problems?.length > 0 && <Callout tone="warn"><b>{plural(data.problems.length, tx('test file has'), tx('test files have'))}{tx(' a mistake and cannot be used.')}</b>{tx(' The other tests are not affected.')}
      <ul style={{ margin: '6px 0 0', paddingInlineStart: 18 }}>{data.problems.map((p: any) => <li key={p.file}><span className="mono">{p.file}</span>: {p.errors.join(' ')}</li>)}</ul></Callout>}
    <Card pad={false} title={title} sub={<>{sub}{data.avg_cost_usd != null ? tx` So far a test here has cost ${usd(data.avg_cost_usd)} on average, measured over ${plural(data.costed, 'test', 'tests')}.` : ''}</>}>
      {agents.length === 0 ? <Empty title={tx('No tests yet')}>{tx('A test is a small file in the panel\'s ')}<span className="mono">evals</span>{tx(' folder, one folder per agent. When one is added, the agent is listed here with a button to run it and the result of each check.')}</Empty>
        : <div dir={fa?'rtl':'ltr'}>
          <div className="row wrap small" style={{padding:'12px 16px',gap:12,background:'var(--sunken)'}}>{
            [[fa?'قبولی معتبر':'Current passes','passed'],[fa?'ناموفق':'Failed','failed'],[fa?'نیازمند تکرار':'Outdated','stale'],[fa?'اجرا نشده':'Never run','new']].map(([label,key])=>
              <span key={key}>{label} <b>{agents.reduce((n,a)=>n+(key==='new'?a.tests-a.ran:a[key]),0)}</b></span>)
          }</div>
          <div className="table-wrap"><table className="table tests">
          <thead><tr><th>{tx('Agent')}</th><th className="r">{tx('Tests')}</th><th>{tx('Last result')}</th><th></th></tr></thead>
          <tbody>{depts.map((d) => <Fragment key={d.id}>
            <tr className="group"><td colSpan={4}><DeptChip dept={d.id} /></td></tr>
            {agents.filter((a) => a.dept === d.id).map((a) => { const open = openAgent === a.agent_id; const failed = a.failed > 0;
              return <Fragment key={a.agent_id}>
                <tr className="click" onClick={() => onOpenAgent(open ? null : a.agent_id)} aria-expanded={open}>
                  <td><div className="row" style={{ gap: 8 }}>{open ? <ChevronDown className="chev" /> : <ChevronRight className="chev" />}<Avatar agentId={a.agent_id} /><button className="linkish plain" style={{ fontWeight: 600 }} onClick={(e) => { e.stopPropagation(); onOpenAgent(open ? null : a.agent_id); }}>{agentName(boot, a.agent_id)}</button></div></td>
                  <td className="r num">{a.tests}</td>
                  <td className="small">{a.running ? <span className="badge info live">{fa?'در حال اجرا':'Running now'}</span> : <span className="row wrap" style={{ gap: 8 }}><span>{a.ran > 0 && <span className={`risk-dot ${failed ? 'high' : a.passed===a.tests ? 'low':'medium'}`} style={{ marginInlineEnd: 8, verticalAlign: 'middle' }} />}<span className={a.ran ? '' : 'muted'}>{fa ? (a.ran ? a.passed+' قبولی از '+a.tests : 'اجرا نشده') : lastResult(a)}</span></span>
                    {!!a.stale && <span className="badge warn">{fa?'نیازمند تکرار':'Rerun needed'}</span>}</span>}</td>
                  <td className="r"><ConfirmButton calm icon={<Play />} text={fa?'اجرای آزمون‌ها':"Run this agent's tests"} disabled={a.running} label={fa ? 'اجرای '+a.tests+' آزمون از سهمیهٔ مدل استفاده می‌کند.' : `Run ${plural(a.tests, 'test', 'tests')} for the ${agentName(boot, a.agent_id)}, one after another. ${USES_PLAN}`}
                    confirmLabel={tx`Yes, run ${plural(a.tests, 'test', 'tests')}${costLine}`} onConfirm={() => start(`/ws/${ws.id}/tests/agents/${a.agent_id}/run`, {}, tx`${plural(a.tests, 'test', 'tests')} started for the ${agentName(boot, a.agent_id)}. The results appear here as each one finishes.`)} /></td>
                </tr>
                {open && <tr className="test-detail"><td colSpan={4}>{a.cases.map((c: any) => <TestCase key={c.id} c={c} costLine={costLine} onOpenRun={setRun}
                  onRun={() => start(`/ws/${ws.id}/tests/run`, { case_id: c.id }, tx('Test started. The result appears here when it finishes.'))} />)}</td></tr>}
              </Fragment>; })}
          </Fragment>)}</tbody></table></div></div>}
    </Card>
    {run && <RunDrawer id={run} onClose={() => setRun(null)} />}
  </>;
}
