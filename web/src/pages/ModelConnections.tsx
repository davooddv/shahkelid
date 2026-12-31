import { isPersian, tx } from '../i18n';
import { useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ExternalLink, RefreshCw } from 'lucide-react';
import { api, fmt, useApp, useData } from '../api';
import { ChatGptSetup, ModelSignIn } from '../ConnectionActions';
import { Button, Callout, Card, ConfirmButton, Field, Input, Select, Status } from '../ui';
import './connections.css';

type ApiProvider = 'openai' | 'claude' | 'gemini' | 'openrouter';
type Provider = ApiProvider | 'custom' | 'auto';
type Auth = 'api' | 'oauth';
type ModelConnections = { api: Record<Exclude<Provider, 'auto'>, { source: 'workspace' | 'environment' | null }>; google: { client: boolean; connected: boolean };
  custom: { baseUrl: string; model?: string } | null };
type AccountModel = { model: string; displayName: string; inputModalities?: string[] };
const labels = { openai: 'OpenAI', claude: 'Claude', gemini: 'Gemini', openrouter: 'OpenRouter', get custom() { return tx('Custom API'); } };
const providerOptions = { get auto() { return tx('Automatic across connections'); }, ...labels };
const providerLabels = { ...labels, openai: 'OpenAI API', chatgpt: 'ChatGPT' };

const validModel = (model: string) => /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(model.trim());
const validCustomModel = (model: string) => model.length <= 200 && /^[a-z0-9][a-z0-9._:-]*(\/[a-z0-9][a-z0-9._:-]*)*$/i.test(model);

function useModelText() {
  const { ws } = useApp();
  const fa = isPersian();
  return (en: string, f: string) => fa ? f : en;
}

function useModelConnections() {
  const { ws } = useApp();
  return useData<ModelConnections>(`/ws/${ws.id}/model-connections`, ['connection']);
}

const keyPages: Record<ApiProvider, string> = { openai: 'https://platform.openai.com/api-keys', claude: 'https://platform.claude.com/settings/keys',
  gemini: 'https://aistudio.google.com/api-keys', openrouter: 'https://openrouter.ai/settings/keys' };
/** Services that offer an OpenAI-compatible API, so the owner only needs a key. */
const services = { DeepSeek: 'https://api.deepseek.com/v1', 'xAI (Grok)': 'https://api.x.ai/v1', Mistral: 'https://api.mistral.ai/v1', Groq: 'https://api.groq.com/openai/v1',
  'Together AI': 'https://api.together.xyz/v1', 'Qwen (Alibaba)': 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' };

function ProviderKey({ provider, connection }: { provider: ApiProvider; connection: ReturnType<typeof useModelConnections> }) {
  const tr = useModelText();
  const { ws, toast } = useApp();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const path = `/ws/${ws.id}/model-connections`;
  const { data, error, reload } = connection;
  const source = data?.api[provider].source;
  return <form className="col connection-controls" onSubmit={async e => {
    e.preventDefault();
    setBusy(true);
    try { await api(`${path}/${provider}`, { method: 'PUT', body: { key } }); setKey(''); await reload(); toast(tx`${labels[provider]} API key verified and saved.`); }
    catch (e) { toast((e as Error).message, true); }
    finally { setBusy(false); }
  }}>
    {error && <Callout tone="warn">{error}</Callout>}
    <p className="small muted">{tr('Paste a key and the panel checks it before saving. ', 'کلید را بچسبان؛ پنل قبل از ذخیره آن را امتحان می‌کند. ')}<a href={keyPages[provider]} target="_blank" rel="noreferrer">{tr('Get a key', 'گرفتن کلید')}</a>{provider === 'gemini' && <> · {tr('Check the project’s quota before scheduling work.', 'پیش از زمان‌بندی کارها سهمیهٔ پروژه را بررسی کن.')}</>}</p>
    {source && <div role="status" className="row wrap"><Status value="connected" /><span>{source === 'workspace' ? tr('Workspace API key', 'کلید این کسب‌وکار') : tr('API key provided by the panel environment', 'کلید مشترک آژانس')}</span></div>}
    <div className="row wrap" style={{ alignItems: 'flex-end' }}>
      <Field label={tx`${labels[provider]} API key`}><Input type="password" autoComplete="off" required maxLength={512} value={key} onChange={e => setKey(e.target.value)} /></Field>
      <Button type="submit" busy={busy} disabled={!key.trim()}>{source ? tr('Verify replacement', 'بررسی کلید جدید') : tr('Connect API', 'اتصال API')}</Button>
      {source === 'workspace' && <ConfirmButton text={tx('Remove key')} label={tx`Remove the saved ${labels[provider]} key for this workspace?`} confirmLabel={tx('Remove key')}
        onConfirm={() => api(`${path}/${provider}`, { method: 'DELETE' }).then(reload).catch(e => toast(e.message, true))} />}
    </div>
  </form>;
}

function CustomConnection({ connection, onConnect }: { connection: ReturnType<typeof useModelConnections>; onConnect: () => void }) {
  const tr = useModelText();
  const { ws, toast } = useApp();
  const [endpoint, setEndpoint] = useState('');
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const path = `/ws/${ws.id}/model-connections/custom`;
  const { data, error, reload } = connection;
  const saved = data?.custom;
  const baseUrl = endpoint.trim();
  const manual = model.trim();
  return <div className="col connection-controls">
    <p className="small muted">{tr("Connect a provider that supports OpenAI-compatible Chat Completions and function calling. Workspace requests go through this endpoint once you select it.", "سرویس باید با Chat Completions در OpenAI سازگار باشد و فراخوانی ابزار را پشتیبانی کند. با انتخاب سرویس، درخواست‌های کسب‌وکار به همین نشانی ارسال می‌شوند.")}</p>
    {error && <Callout tone="warn">{error}</Callout>}
    {saved && <div className="row wrap">
      <Status value="connected" /><span>{saved.baseUrl}{saved.model && <> · {saved.model}</>}</span>
      <Button onClick={() => { setEditing(!editing); setEndpoint(saved.baseUrl); setModel(saved.model ?? ''); setKey(''); }}>
        {editing ? tx('Cancel') : tx('Edit connection')}
      </Button>
      <ConfirmButton text={tx('Disconnect')} label={tx('Remove the Custom API connection for this workspace?')} confirmLabel={tx('Disconnect')}
        onConfirm={() => api(path, { method: 'DELETE' }).then(reload).catch(e => toast(e.message, true))} />
    </div>}
    {data && (!saved || editing) && <form className="col connection-controls" onSubmit={async e => {
      e.preventDefault();
      setBusy(true);
      try {
        await api(path, { method: 'PUT', body: { baseUrl, key, ...(manual ? { model: manual } : {}) } });
        setKey(''); setEditing(false); onConnect(); await reload();
        toast(tx('Custom API connection saved.'));
      } catch (e) { toast((e as Error).message, true); }
      finally { setBusy(false); }
    }}>
      <div className="form-grid">
        <Field label={tr("Service", "سرویس")}><Select value={Object.values(services).includes(baseUrl) ? baseUrl : ''} onChange={e => setEndpoint(e.target.value)}
          options={[{ value: '', label: tr('Another address', 'نشانی دیگر') }, ...Object.entries(services).map(([label, value]) => ({ value, label }))]} /></Field>
        <Field label={tr("API base URL", "نشانی پایهٔ API")}><Input type="url" required placeholder="https://api.provider.com/v1" maxLength={1000}
          value={endpoint} onChange={e => setEndpoint(e.target.value)} /></Field>
        <Field label={tr("API key", "کلید API")}><Input type="password" autoComplete="off" required maxLength={2048} value={key} onChange={e => setKey(e.target.value)} /></Field>
      </div>
      <details className="model-advanced">
        <summary>{tr("My provider requires a manual model ID", "می‌خواهم شناسهٔ مدل را دستی وارد کنم")}</summary>
        <Field label={tr("Manual model ID", "شناسهٔ مدل")} hint={tr("Use this when the provider has no model catalogue. One sample function-call request may use API credit.", "اگر فهرست مدل‌ها در دسترس نیست، شناسه را وارد کنید. یک درخواست آزمایشی برای بررسی فراخوانی ابزار ارسال می‌شود و ممکن است هزینه داشته باشد.")}>
          <Input value={model} maxLength={200} onChange={e => setModel(e.target.value)} />
        </Field>
      </details>
      <div><Button type="submit" busy={busy} disabled={!baseUrl || !key.trim() || (!!manual && !validCustomModel(manual))}>{tr("Connect API", "اتصال API")}</Button></div>
    </form>}
  </div>;
}

const roleNamesFa: Record<string, string> = {
  'desk-fast': 'پاسخ کوتاه مدیر', 'desk-deep': 'تحلیل تخصصی مدیر', 'meta-pulse': 'پایش روزانهٔ تبلیغات',
  'seo-onpage-auditor': 'تحقیق و استراتژی', 'meta-builder': 'تولید محتوا', 'ops-integrations': 'بررسی سایت و ردیابی',
};

function ModelRoutingPreview() {
  const tr = useModelText();
  const { ws } = useApp();
  const { data, error, loading, reload } = useData<{ id: string; name: string; provider?: keyof typeof providerLabels; model?: string; image_model?: string; reason: string }[]>(
    `/ws/${ws.id}/model-routing`, ['connection', 'agent_model', 'model_login']);
  const routes = data;
  const [testing,setTesting]=useState('');
  const [check,setCheck]=useState<{routes:typeof routes; role:string; text:string; failed:boolean}>();
  async function testRoute(row:NonNullable<typeof routes>[number]) {
    setTesting(row.id);
    setCheck(undefined);
    try {
      const result=await api(`/ws/${ws.id}/model-routing/check`,{body:{role:row.id,model:row.model,provider:row.provider}});
      const tokens=result.input!=null && result.output!=null
        ? tr(`${result.input} in · ${result.output} out`,`${result.input} توکن ورودی · ${result.output} خروجی`)
        : tr('Usage not reported','مصرف اعلام نشد');
      setCheck({routes,role:row.id,failed:false,text:tr('Tool and calculation passed','ابزار و محاسبه درست بود')+
        ' · '+(result.ms/1000).toFixed(1)+tr(' s · ',' ثانیه · ')+tokens});
    } catch(e) {
      setCheck({routes,role:row.id,failed:true,text:tr('Check failed','آزمون ناموفق بود')+' · '+(e as Error).message});
    } finally { setTesting(''); }
  }
  return <section className="col connection-controls" aria-label={tx('Model routing preview')}>
    <div className="row wrap"><strong>{tr("Models planned for new jobs", "مدل پیشنهادی برای کارهای جدید")}</strong><Button disabled={!!testing} icon={<RefreshCw />} onClick={reload}>{tr("Refresh", "به‌روزرسانی")}</Button></div>
    {routes?.some(r=>r.model) && <p className="small muted">{tr('Test a model with fictional data and one read-only tool. Uses plan or API credit.','آزمون مدل با دادهٔ ساختگی و یک ابزار فقط‌خواندنی انجام می‌شود و از سهمیه یا اعتبار API مصرف می‌کند.')}</p>}
    {loading && <span className="small muted" role="status">{tr("Checking connected models…", "در حال بررسی مدل‌های متصل…")}</span>}
    {error && <Callout tone="warn">{error}</Callout>}
    {routes?.length && routes.every(r => !r.model && r.reason === routes[0].reason)
      ? <Callout tone="warn">{tx(routes[0].reason)}</Callout>
      : routes && <dl className="model-route-list">{routes.map(row => <div key={row.id}><dt>{tr(row.name, roleNamesFa[row.id] ?? row.name)}</dt>
      <dd>{row.provider && row.model ? <><b>{row.model}</b><span>{providerLabels[row.provider]} · {tx(row.reason)}</span>
        {routes.find(r=>r.provider===row.provider && r.model===row.model)===row &&
          <div><Button size="sm" className="model-check" busy={testing===row.id} disabled={!!testing} onClick={()=>testRoute(row)}>
            {tr('Test model','آزمون مدل')}</Button></div>}
        {check?.routes===routes && check?.role===row.id &&
          <small role={check.failed?'alert':'status'} style={{color:check.failed?'var(--bad)':'var(--ink)'}}>{check.text}</small>}
        {row.image_model && <span>{tx('Image generation · ')}{row.image_model}</span>}</> : <span>{tx(row.reason)}</span>}</dd>
    </div>)}</dl>}
  </section>;
}

function GeminiSignIn({ connection }: { connection: ReturnType<typeof useModelConnections> }) {
  const tr = useModelText();
  const { ws, toast } = useApp();
  const { data, error, reload } = connection;
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const root = '/ws/' + ws.id + '/gemini';
  const client = data?.google.client;
  const connected = data?.google.connected;
  return <div className="col connection-controls">
    <p className="small muted">{tx('Sign in with a Google account that can use your Google Cloud project with Vertex AI enabled.')}</p>
    {error && <Callout tone="warn">{error}</Callout>}
    {connected && <div role="status">{tx('Signed in to Google Cloud.')}</div>}
    {client && <div className="row wrap">
      <a className="btn" href={'/api' + root + '/authorize'} target="_blank" rel="noreferrer"><ExternalLink />{connected ? tx('Reconnect Google') : tx('Sign in with Google')}</a>
      {connected && <ConfirmButton text={tx('Disconnect')} label={tx('Disconnect Gemini for this workspace?')} confirmLabel={tx('Disconnect')}
        onConfirm={() => api(root + '/disconnect', { method: 'POST' }).then(reload).catch(e => toast(e.message, true))} />}
      <Button icon={<RefreshCw />} onClick={reload}>{tx('Check sign-in')}</Button>
      <Button onClick={() => setEditing(value => !value)}>{editing ? tx('Cancel file change') : tx('Replace OAuth file')}</Button>
    </div>}
    {data && (!client || editing) && <div className="col connection-controls">
      <span className="small muted">{tr("Upload the JSON from a Google OAuth client of type Desktop app. This is a one-time setup for this workspace.", "فایل JSON کلاینت Google OAuth از نوع Desktop app را یک بار برای این کسب‌وکار بارگذاری کنید.")}</span>
      <div className="row wrap">
        <Field label={tx('Google Desktop OAuth JSON')}><input type="file" accept=".json,application/json" disabled={busy} onChange={async event => {
          const field = event.currentTarget;
          const file = field.files?.[0];
          field.value = '';
          if (!file) return;
          setBusy(true);
          try {
            if (file.size > 32_000) throw new Error(tx('Choose a Google Desktop OAuth JSON file under 32 KB.'));
            let client: unknown;
            try { client = JSON.parse(await file.text()); } catch { throw new Error(tx('The selected file is not valid JSON.')); }
            await api(root + '/client', { method: 'PUT', body: client });
            await reload();
            setEditing(false);
            toast(tx('Google OAuth file saved.'));
          } catch (e) { toast((e as Error).message, true); }
          finally { setBusy(false); }
        }} /></Field>
        <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">{tx('Google Cloud OAuth clients')}</a>
      </div>
    </div>}
  </div>;
}

/** Every way to add a model, each with its state and its own setup. Whatever is connected here is used by automatic routing. */
export function ModelSourcesCard() {
  const tr = useModelText();
  const { ws } = useApp();
  const connection = useModelConnections();
  const chat = useData<{ status: string }>('/chatgpt/status', ['model_login']);
  const claude = useData<{ logged_in?: boolean; method?: string }>('/claude/oauth-status', ['model_login']);
  const keys = connection.data?.api;
  const sources: { id: string; name: string; note: string; on: boolean | undefined; body: ReactNode }[] = [
    { id: 'chatgpt', name: 'ChatGPT', note: tr('Your ChatGPT account, no key needed', 'با حساب ChatGPT، بدون کلید'), on: chat.data ? chat.data.status === 'connected' : chat.error ? false : undefined, body: <ModelSignIn provider="chatgpt" onChange={chat.reload} /> },
    { id: 'claude', name: 'Claude', note: tr('Your Claude account, no key needed', 'با حساب Claude، بدون کلید'), on: claude.data ? !!claude.data.logged_in && claude.data.method === 'claude.ai' : claude.error ? false : undefined, body: <ModelSignIn provider="claude" onChange={claude.reload} /> },
    ...(['openai', 'claude', 'gemini', 'openrouter'] as const).map(id => ({ id: id + '-api', name: labels[id] + ' API',
      note: id === 'openrouter' ? tr('One key for GPT, Claude, Gemini and more', 'یک کلید برای GPT، Claude، Gemini و بقیه') : tr('With an API key', 'با کلید API'),
      on: keys ? !!keys[id].source : connection.error ? false : undefined, body: <ProviderKey provider={id} connection={connection} /> })),
    { id: 'custom', name: tr('Other services', 'سرویس‌های دیگر'), note: 'DeepSeek, Grok, Mistral, Groq, Together, Qwen', on: connection.data ? !!connection.data.custom : connection.error ? false : undefined,
      body: <CustomConnection key={ws.id} connection={connection} onConnect={() => {}} /> },
  ];
  return <Card title={tr('Connect a model', 'اتصال مدل')}>
    <div className="col connection-controls">
      <p className="small muted">{tr('Connect one or more. The panel picks the best one for each job by itself. Accounts are shared by all your businesses; API keys belong to this business.', 'یکی یا چند تا را وصل کن. پنل برای هر کار بهترین را خودش انتخاب می‌کند. حساب‌ها بین همهٔ بیزینس‌هایت مشترک‌اند و کلید API فقط مال همین بیزینس است.')}</p>
      {connection.error && <Callout tone="warn">{connection.error}</Callout>}
      <div className="model-sources">{sources.map(row => <details key={row.id} data-source={row.id}>
        <summary><span><b>{row.name}</b><small>{row.note}</small></span>
          <span className={'connection-state ' + (row.on ? 'ready' : '')}>{row.on === undefined ? tr('Checking…', 'در حال بررسی…') : row.on ? tr('Connected', 'وصل است') : tr('Connect', 'اتصال')}</span></summary>
        <div className="model-source-body">{row.body}</div>
      </details>)}</div>
    </div>
  </Card>;
}

export function AgencyModelsCard({ initialProvider, initialAuth, inline = false }: { initialProvider?: Provider; initialAuth?: Auth; inline?: boolean } = {}) {
  const tr = useModelText();
  const { ws, toast, reloadBoot } = useApp();
  const saved = ws.settings.agency_model;
  const [provider, setProvider] = useState<Provider>(initialProvider ?? (Object.hasOwn(providerOptions, saved?.provider ?? '') ? saved.provider : saved ? 'openai' : 'auto'));
  const [method, setMethod] = useState<Auth>(initialAuth ?? saved?.auth ?? 'oauth');
  const [models, setModels] = useState<Partial<Record<Provider, string>>>(saved?.model ? { [saved.provider]: saved.model } : {});
  const [vertexModel, setVertexModel] = useState<string>(saved?.provider === 'gemini' && saved.auth === 'oauth' ? saved.model ?? '' : '');
  const [project, setProject] = useState(saved?.project ?? saved?.gemini_project ?? '');
  // A connection this business made is in use unless the owner leaves it out here.
  const [openRouterChoice, setUseOpenRouter] = useState<boolean | undefined>(saved?.openrouter);
  const [customChoice, setUseCustom] = useState<boolean | undefined>(saved?.custom === false ? false : undefined);
  const [useVertex, setUseVertex] = useState(!!saved?.gemini_project);
  const [codexMode, setCodexMode] = useState<'auto' | 'fixed'>(saved?.routing?.mode ?? 'auto');
  const [codexModel, setCodexModel] = useState<string>(saved?.routing?.model ?? '');
  const [allowed, setAllowed] = useState<string[]>(saved?.routing?.models ?? []);
  const [advanced, setAdvanced] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const connection = useModelConnections();
  const automatic = provider === 'auto';
  const auth = provider === 'openrouter' || provider === 'custom' ? 'api' : method;
  const chatGpt = provider === 'openai' && auth === 'oauth';
  const claude = provider === 'claude' && auth === 'oauth';
  const vertex = provider === 'gemini' && auth === 'oauth';
  const apiSource = provider === 'auto' ? null : connection.data?.api[provider]?.source;
  const customEndpoint = connection.data?.custom?.baseUrl;
  const useOpenRouter = openRouterChoice ?? connection.data?.api.openrouter.source === 'workspace';
  const useCustom = customChoice ?? !!customEndpoint;
  const { data: chatAccount, reload: checkChat } = useData<{ status: string }>(chatGpt ? '/chatgpt/status' : null, ['model_login']);
  const { data: claudeAccount } = useData<{ logged_in: boolean; method: string }>(claude ? '/claude/oauth-status' : null, ['model_login']);
  const cataloguePath = chatGpt && chatAccount?.status === 'connected'
    ? '/chatgpt/models' + (refresh ? '?refresh=1&request=' + refresh : '')
    : auth === 'api' && apiSource && advanced ? '/ws/' + ws.id + '/model-connections/' + provider + '/models' : null;
  const { data: catalogue, error: catalogueError, loading } = useData<AccountModel[]>(cataloguePath, ['connection', 'model_login']);
  const model = (vertex ? vertexModel : models[provider] ?? '').trim();
  const settings = automatic ? { provider: 'auto' as const, ...(openRouterChoice != null ? { openrouter: openRouterChoice } : {}), ...(customChoice === false ? { custom: false } : {}),
    ...(useCustom && customEndpoint && saved?.custom_endpoint ? { custom_endpoint: customEndpoint } : {}), ...(useVertex ? { gemini_project: project.trim() } : {}) }
    : chatGpt
    ? { provider: 'chatgpt' as const, routing: codexMode === 'fixed' ? { mode: codexMode, model: codexModel.trim() } : { mode: codexMode, models: allowed } }
    : { provider, auth, ...(provider === 'custom' ? { endpoint: connection.data?.custom?.baseUrl } : {}),
      ...(model ? { model } : {}), ...(vertex ? { project: project.trim() } : {}) };
  const customChanged = saved?.provider === 'auto' && !!saved.custom_endpoint && saved.custom_endpoint !== customEndpoint;
  const changed = JSON.stringify(settings) !== JSON.stringify(saved ?? { provider: 'auto' });
  const connected = automatic ? !!connection.data && (!useVertex || connection.data.google.connected) &&
    (!useCustom || !!customEndpoint) && (!useOpenRouter || !!connection.data.api.openrouter.source)
    : chatGpt ? !!catalogue?.length : claude ? claudeAccount?.logged_in && claudeAccount.method === 'claude.ai'
    : vertex ? connection.data?.google.connected : provider === 'custom' ? !!connection.data?.custom : !!apiSource;
  const valid = (chatGpt ? codexMode === 'auto' || validModel(codexModel) : !model ||
    (provider === 'custom' ? validCustomModel(model) :
      provider === 'openrouter' ? /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/i.test(model) && model.length <= 150 : validModel(model))) &&
    (provider !== 'custom' || !model || !catalogue || catalogue.some(row => row.model === model)) &&
    ((!vertex && !(automatic && useVertex)) || /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project.trim()));
  const active = !saved || saved.provider === 'auto' ? tr('Automatic across connections', 'انتخاب خودکار بین اتصال‌ها') : saved.provider === 'mixed' ? 'Claude + OpenAI'
    : (saved.provider === 'chatgpt' ? tx('OpenAI · ChatGPT sign-in') : (labels[saved.provider as keyof typeof labels] ?? saved.provider) + (saved.auth === 'api' ? tx(' · API key') : tx(' · account sign-in')));
  async function save(next: typeof settings) {
    setBusy(true);
    try {
      if (next?.provider === 'gemini' && next.auth === 'oauth') await api('/ws/' + ws.id + '/gemini/check', { body: next });
      if (next?.provider === 'auto' && next.gemini_project) await api('/ws/' + ws.id + '/gemini/check',
        { body: { provider: 'gemini', auth: 'oauth', project: next.gemini_project } });
      await api('/workspaces/' + ws.id, { method: 'PUT', body: { settings: { agency_model: next } } });
      await reloadBoot();
      toast(next.provider === 'auto' ? tr('Automatic routing saved.', 'انتخاب خودکار ذخیره شد.') : tr('Model connection selected for this workspace.', 'اتصال برای این کسب‌وکار انتخاب شد.'));
    } catch (e) { toast((e as Error).message, true); }
    finally { setBusy(false); }
  }
  return <Card title={inline ? tr("Connect a model", "اتصال مدل") : tr('Routing and advanced settings', 'انتخاب مدل و تنظیمات پیشرفته')}>
    <div className="col connection-controls">
      <div className="row wrap"><strong>{tr("Using in this workspace", "مدل فعلی این کسب‌وکار")}</strong><span>{active}</span></div>
      <div className="form-grid">
        <Field label={tr("Provider", "ارائه‌دهنده")}><Select value={provider} onChange={e => setProvider(e.target.value as Provider)}
          options={Object.entries(providerOptions).map(([value, label]) => ({ value, label: value === 'auto' ? tr(label, 'انتخاب خودکار بین اتصال‌ها') : label }))} /></Field>
        {!automatic && provider !== 'openrouter' && provider !== 'custom' && <Field label={tr("Connection method", "روش اتصال")}><Select value={method} onChange={e => setMethod(e.target.value as Auth)}
          options={[{ value: 'oauth', label: tr('Sign in with account', 'ورود با حساب کاربری') }, { value: 'api', label: tr('API key', 'کلید API') }]} /></Field>}
      </div>
      {chatGpt && <><ChatGptSetup />
        {loading && <span role="status" className="small muted">{tr("Checking ChatGPT models…", "در حال بررسی مدل‌های ChatGPT…")}</span>}
        {catalogueError && <Callout tone="warn">{catalogueError}<div><Button icon={<RefreshCw />} onClick={() => { void checkChat(); setRefresh(n => n + 1); }}>{tr("Retry model check", "بررسی دوبارهٔ مدل‌ها")}</Button></div></Callout>}
      </>}
      {claude && <ModelSignIn provider="claude" />}
      {vertex && <>
        <p className="small muted">{tr("This sign-in uses Vertex AI in a Google Cloud project. Check billing and model access for the project. A Gemini app subscription alone does not configure this connection.", "این روش به پروژهٔ Google Cloud با دسترسی و پرداخت فعال برای Vertex AI نیاز دارد. اشتراک اپلیکیشن Gemini به‌تنهایی کافی نیست.")}</p>
        <Field label={tr("Google Cloud project ID", "شناسهٔ پروژهٔ Google Cloud")}><Input value={project} onChange={e => setProject(e.target.value)} placeholder="my-cloud-project" maxLength={30} /></Field>
        <GeminiSignIn connection={connection} />
      </>}
      {automatic && <>
        <p className="small muted">{tr("Connect any account or API key. For each job the panel picks the model that suits it, and moves to the next connection when one reaches its limit.", "هر حساب یا کلید API را وصل کن. پنل برای هر کار مدل مناسب را خودش انتخاب می‌کند و اگر سهمیهٔ یکی تمام شد، سراغ اتصال بعدی می‌رود.")}</p>
        <fieldset className="col connection-controls"><legend>{tr("Also choose from", "این اتصال‌ها هم در انتخاب باشند")}</legend>
          <label><input type="checkbox" checked={useOpenRouter} disabled={!useOpenRouter && !connection.data?.api.openrouter.source}
            onChange={e => setUseOpenRouter(e.target.checked)} /> OpenRouter</label>
          <label><input type="checkbox" checked={useCustom} disabled={!useCustom && !customEndpoint}
            onChange={e => setUseCustom(e.target.checked)} />{tx(' Custom API')}{customEndpoint && <span className="muted"> · {customEndpoint}</span>}</label>
          <label><input type="checkbox" checked={useVertex} disabled={!useVertex && !connection.data?.google.connected}
            onChange={e => setUseVertex(e.target.checked)} /> {tr('Gemini via Google Cloud sign-in', 'ورود به Gemini از طریق Google Cloud')}</label>
          {useVertex && <Field label={tr("Google Cloud project ID", "شناسهٔ پروژهٔ Google Cloud")}><Input value={project} onChange={e => setProject(e.target.value)}
            placeholder="my-cloud-project" maxLength={30} /></Field>}
        </fieldset>
        {customChanged && useCustom && <Callout tone="warn">{tr("Save automatic routing to authorize the current Custom API address.", "برای تأیید نشانی جدید API، تنظیمات انتخاب خودکار را ذخیره کنید.")}</Callout>}
      </>}
      {!automatic && auth === 'api' && <>
        {provider === 'openrouter' && <p className="small muted">{tr("Use one OpenRouter key for supported GPT, Claude and Gemini models. When selected, workspace requests go through OpenRouter.", "با یک کلید OpenRouter به مدل‌های پشتیبانی‌شده دسترسی دارید. با انتخاب این اتصال، درخواست‌های کسب‌وکار از OpenRouter عبور می‌کنند.")}</p>}
        {provider === 'custom' ? <CustomConnection key={ws.id} connection={connection} onConnect={() => setModels(previous => ({ ...previous, custom: '' }))} />
          : <ProviderKey key={provider} provider={provider} connection={connection} />}
      </>}
      {provider === 'custom' && saved?.provider === 'custom' && connection.data && saved.endpoint !== connection.data.custom?.baseUrl &&
        <Callout tone="warn">{tx('Select the current Custom API endpoint to resume new jobs.')}</Callout>}
      <div className="row wrap">
        <Button variant="primary" busy={busy} disabled={!connected || !changed || !valid} onClick={() => save(settings)}>
          {changed ? (automatic ? tr('Save automatic routing', 'ذخیرهٔ انتخاب خودکار') : tr('Use this connection', 'استفاده از این اتصال')) : (automatic ? tr('Automatic routing active', 'انتخاب خودکار فعال است') : tr('Selected for this workspace', 'اتصال فعلی این کسب‌وکار'))}
        </Button>
        {!automatic && <Button disabled={busy} onClick={() => setProvider('auto')}>{tr("Set up automatic routing", "تنظیم انتخاب خودکار")}</Button>}
      </div>
      {!automatic && <p className="small muted">{tr("Automatic model selection chooses an available model within this connection for each job.", "پنل بر اساس نوع کار از مدل‌های همین اتصال انتخاب می‌کند.")}</p>}
      {!automatic && <details className="model-advanced" onToggle={event => setAdvanced(event.currentTarget.open)}>
        <summary>{tr("Advanced model settings", "تنظیمات پیشرفتهٔ مدل")}</summary>
        {advanced && <div className="col connection-controls">
          {chatGpt ? <>
            <Field label={tr("Model selection", "انتخاب مدل")}><Select value={codexMode} onChange={e => setCodexMode(e.target.value as 'auto' | 'fixed')}
              options={[{ value: 'auto', label: tr('Automatic by role', 'خودکار بر اساس نقش') }, { value: 'fixed', label: tr('Fixed model', 'مدل ثابت') }]} /></Field>
            {codexMode === 'fixed' && <Field label={tx('Codex model ID')}><Input list="agency-catalogue" value={codexModel} onChange={e => setCodexModel(e.target.value)} autoComplete="off" /></Field>}
            {codexMode === 'auto' && (catalogue?.length || allowed.length) ? <fieldset><legend>{tr("Limit automatic routing to these models", "انتخاب خودکار را به این مدل‌ها محدود کن")}</legend>
              <div className="row wrap">{[...(catalogue ?? []), ...allowed.filter(id => !catalogue?.some(m => m.model === id)).map(id => ({ model: id, displayName: id }))].map(m =>
                <label key={m.model}><input type="checkbox" checked={allowed.includes(m.model)} disabled={allowed.length >= 20 && !allowed.includes(m.model)}
                  onChange={e => setAllowed(e.target.checked ? [...allowed, m.model] : allowed.filter(id => id !== m.model))} /> {m.displayName || m.model}</label>)}</div>
            </fieldset> : null}
          </> : !automatic && <Field label={tr("Model ID (optional)", "شناسهٔ مدل (اختیاری)")} hint={tr("Leave blank for automatic model selection.", "برای انتخاب خودکار خالی بگذارید.")}>
            <Input value={vertex ? vertexModel : models[provider] ?? ''} onChange={e => vertex ? setVertexModel(e.target.value) : setModels({ ...models, [provider]: e.target.value })}
              list="agency-catalogue" maxLength={provider === 'custom' ? 200 : provider === 'openrouter' ? 150 : 100} />
          </Field>}
          <datalist id="agency-catalogue">{catalogue?.map(m => <option key={m.model} value={m.model}>{m.displayName}</option>)}</datalist>
          {auth === 'api' && catalogueError && <Callout tone="warn">{catalogueError}</Callout>}
        </div>}
      </details>}
      {!inline && <ModelRoutingPreview key={ws.id + JSON.stringify(saved)} />}
    </div>
  </Card>;
}


type RankedRow = { key: string; provider: string; model: string; label: string; tier: string; billing: 'subscription' | 'api' };
type RankingTier = { id: 'deep' | 'standard' | 'fast'; name: string; nameFa: string; line: string; custom: boolean; agents: string[]; models: RankedRow[] };
const rankProviders: Record<string, string> = { chatgpt: 'ChatGPT', claude: 'Claude', mixed: 'Claude', openai: 'OpenAI', gemini: 'Gemini', openrouter: 'OpenRouter', get custom() { return tx('Custom API'); } };
const sizeLabel: Record<string, string> = { get deep() { return tx('Top tier'); }, get standard() { return tx('Mid tier'); }, get fast() { return tx('Light tier'); } };

/** The ranked list automatic routing follows for each kind of job, with the owner's own order when set. */
export function ModelRankingCard() {
  const tr = useModelText();
  const { ws, toast, reloadBoot } = useApp();
  const [whole, setWhole] = useState(false);
  const { data, error, loading, reload } = useData<{ automatic: boolean; plan: string; resting?: { provider: string; until: string }[]; tiers: RankingTier[] }>(`/ws/${ws.id}/model-ranking`, ['connection', 'agent_model', 'model_login']);
  const [busy, setBusy] = useState('');
  async function order(tier: RankingTier, keys: string[] | null) {
    setBusy(tier.id);
    try { await api(`/ws/${ws.id}/model-ranking/${tier.id}`, { method: 'PUT', body: { keys: keys ?? [] } }); await reload(); }
    catch (e) { toast((e as Error).message, true); }
    finally { setBusy(''); }
  }
  const move = (tier: RankingTier, index: number, step: number) => {
    const keys = tier.models.map(m => m.key);
    const [item] = keys.splice(index, 1);
    keys.splice(index + step, 0, item);
    void order(tier, keys);
  };
  async function useAutomatic() {
    try { await api(`/workspaces/${ws.id}`, { method: 'PUT', body: { settings: { agency_model: { provider: 'auto' } } } }); await reloadBoot(); await reload(); toast(tx('This business now follows the model ranking.')); }
    catch (e) { toast((e as Error).message, true); }
  }
  return <Card title={tr("Which model does which job", "کدام مدل، کدام کار")}>
    <div className="col connection-controls">
      <p className="small muted"><bdi>{ws.name}</bdi> · {tr('The panel matches the model to the task and favours this business’s connections. It compares available prices for routine work. Shared logins can also be used.', 'پنل نوع کار و اتصال‌های همین کسب‌وکار را در اولویت قرار می‌دهد. برای کارهای روزمره، قیمت‌های قابل مقایسه را هم بررسی می‌کند. حساب‌های مشترک نیز در دسترس‌اند.')}</p>
      {data?.tiers[0]?.models.some(m => m.provider === 'claude' && m.billing === 'subscription') &&
        <p className="small muted">{tr("Claude sign-in shows model families. Your plan determines access at run time.", "برای حساب Claude خانواده‌های مدل نمایش داده می‌شوند. دسترسی نهایی هنگام اجرا به اشتراک شما بستگی دارد.")}</p>}
      {ws.settings?.agency_model?.gemini_project && <Callout tone="warn">{tr("Google Cloud model access is checked per job. With Vertex AI enabled, automatic routing compares eligible connections directly and skips this list.", "تا وقتی Vertex AI فعال است، پنل برای هر کار اتصال‌ها را مستقیماً بررسی می‌کند و این فهرست در انتخاب مدل نقشی ندارد.")}</Callout>}
      {data && !data.automatic && <Callout tone="warn">{tr('This business uses one connection. Switching to automatic enables eligible shared connections.', 'این کسب‌وکار از یک اتصال مشخص استفاده می‌کند. با انتخاب خودکار، اتصال‌های مشترک مجاز هم قابل استفاده می‌شوند.')}<div><Button onClick={useAutomatic}>{tr("Follow the ranking", "استفاده از اولویت‌ها")}</Button></div></Callout>}
      <div className="row wrap"><Button icon={<RefreshCw />} busy={busy === 'refresh'} disabled={!!busy} onClick={async () => {
        setBusy('refresh');
        try { await api(`/ws/${ws.id}/model-ranking?refresh=1`); await reload(); }
        catch (e) { toast((e as Error).message, true); } finally { setBusy(''); }
      }}>{tr("Refresh connected models", "به‌روزرسانی فهرست مدل‌ها")}</Button>{data && <span className="small muted">{tr('Model plan', 'طرح انتخاب مدل')} · {({ balanced: tx('Balanced'), saver: tx('Saver') } as Record<string, string>)[data.plan] ?? tx('Best everywhere')}</span>}</div>
      {loading && !data && <span className="small muted" role="status">{tr("Checking connected models…", "در حال بررسی مدل‌های متصل…")}</span>}
      {error && <Callout tone="warn">{error}</Callout>}
      {data?.resting?.map(row => <Callout key={row.provider} tone="warn">{tr(`${rankProviders[row.provider] ?? row.provider} refused the last job, so others go first until ${fmt.time(row.until).slice(0, 5)}.`, `${rankProviders[row.provider] ?? row.provider} کار آخر را نپذیرفت. تا ساعت ${fmt.time(row.until).slice(0, 5)} اتصال‌های دیگر جلوتر هستند.`)}</Callout>)}
      {data && <div className="rank-grid">{data.tiers.map(tier => <section key={tier.id} className="rank-tier" aria-label={tier.name}>
        <header><strong>{tr(tier.name, tier.nameFa)}</strong></header>
        <p className="small muted">{tr(tier.line, { deep: 'مدیران، تحلیلگران و اجرای تغییر تأییدشده', standard: 'تولید محتوا، ساخت کمپین و ممیزی', fast: 'بررسی اتصال‌ها، پایش روزانه و پاسخ کوتاه' }[tier.id])}.</p>
        <details className="small"><summary>{tier.agents.length} {tr('agents use this list', 'ایجنت از این فهرست استفاده می‌کنند')}</summary><p className="muted">{tier.agents.join(', ')}</p></details>
        {tier.models.length ? <ol className="rank-list">{(whole ? tier.models : tier.models.slice(0, 4)).map((m, i) => <li key={m.key} className={i === 0 ? 'rank-first' : undefined}>
          <span className="rank-no">{i + 1}</span>
          <span className="rank-name"><b>{m.label}</b><span className="small muted">{rankProviders[m.provider] ?? m.provider} · {m.billing === 'subscription' ? tx('account plan') : tr('API key', 'کلید API')} · {sizeLabel[m.tier]}</span></span>
          <span className="rank-move">
            <button type="button" aria-label={tx`Move ${m.label} up`} disabled={!!busy || i === 0} onClick={() => move(tier, i, -1)}><ArrowUp size={14} /></button>
            <button type="button" aria-label={tx`Move ${m.label} down`} disabled={!!busy || i === tier.models.length - 1} onClick={() => move(tier, i, 1)}><ArrowDown size={14} /></button>
          </span>
        </li>)}</ol> : <p className="small muted">{tr("No model connected yet.", "هنوز مدلی متصل نیست.")}</p>}
        {tier.custom && <Button disabled={!!busy} onClick={() => order(tier, null)}>{tr("Use the panel's order", "بازگشت به ترتیب پیش‌فرض")}</Button>}
      </section>)}</div>}
      {data?.tiers.some(tier => tier.models.length > 4) && <div><Button size="sm" onClick={() => setWhole(!whole)}>{whole ? tr('Show fewer models', 'نمایش کمتر') : tr('Show every connected model', 'نمایش همهٔ مدل‌های متصل')}</Button></div>}
    </div>
  </Card>;
}
