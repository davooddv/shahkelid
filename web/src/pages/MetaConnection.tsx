import { tx } from '../i18n';
import { useState } from 'react';
import { api, fmt, useApp, useData } from '../api';
import { Button, Callout, Card, ConfirmButton, Field, Input, Select, Status, Toggle } from '../ui';
import { metaConnectionLabel, type MetaConnectionState } from '../ConnectionActions';

export function MetaConnection({ fa = false, onOther, inline = false }: { fa?: boolean; onOther?: () => void; inline?: boolean }) {
  const { ws, toast, reloadBoot } = useApp();
  const tr = (en: string, f: string) => fa ? f : en;
  const { data, error, reload } = useData<any>(`/ws/${ws.id}/connections`, ['connection', 'meta_access']);
  const [account, setAccount] = useState(ws.settings.meta_account_id ?? '');
  const [page, setPage] = useState(ws.settings.meta_page_id ?? '');
  const [connector, setConnector] = useState('');
  const [busy, setBusy] = useState('');
  const connection: MetaConnectionState | undefined = data?.meta_connection;
  const status = connection?.status;
  const accounts: { id: string; name: string }[] | null = connection?.accounts ?? null;
  const accountChoice = String(account).replace(/^act_/, '');
  const access = data?.meta_access;
  const saveAccess = async (key: 'read' | 'write', value: boolean) => {
    setBusy('permissions');
    try {
      if (inline && key === 'write') await api(`/ws/${ws.id}/desk/meta-access`, { method: 'PUT', body: {
        write: value, confirmed: true, checked: connection?.checked_at, account: ws.settings.meta_account_id || null,
      } });
      else await api(`/ws/${ws.id}/connections/meta-access`, { method: 'PUT', body: { [key]: value } });
      await reload();
    }
    catch (e) { toast((e as Error).message, true); }
    finally { setBusy(''); }
  };
  const accountReady = status === 'connected' && connection?.read_enabled && connection.account_visible;
  const blocked = data?.locks?.meta;
  const lockText = fa && accountReady && blocked
    ? access?.legacy?.broad || (access?.legacy?.exact && !access.writeConfigured) ? 'قواعد این پروژه اجازهٔ اجرای تغییرات متا را نمی‌دهند.'
      : !access?.write ? 'اجرای تغییرات تأییدشده برای این پروژه خاموش است.' : 'مجوزهای اپراتور اجرا را در بخش تیم بررسی کنید.'
    : data?.locks?.metaReason && tx(data.locks.metaReason);
  return <Card title={tr('Meta account setup', 'تنظیم حساب متا')} actions={connection && <Status value={status === 'connected' && !accountReady ? 'pending' : connection.status} label={metaConnectionLabel(connection, fa)} />}>
    <div className="col connection-controls">
      {status === 'not_configured' ? <form className="col connection-controls" onSubmit={async e => {
        e.preventDefault();
        const url = URL.parse(connector.trim());
        if (!url || url.protocol !== 'https:' || url.username || url.password) return toast(tr('Enter the HTTPS address supplied by your Meta Ads connector.', 'نشانی HTTPS سرویس اتصال متا را وارد کنید.'), true);
        setBusy('connector');
        try {
          const current = (data.connectors ?? []).filter((c: any) => c.name !== 'meta-ads');
          await api(`/workspaces/${ws.id}`, { method: 'PUT', body: { settings: { connectors: [...current, { name: 'meta-ads', type: 'http', url: url.href }] } } });
          setConnector('');
          await Promise.all([reloadBoot(), reload()]);
          toast(tr('Connector saved. Run the connection check next.', 'اتصال ذخیره شد. حالا دسترسی را آزمایش کنید.'));
        } catch (e) { toast((e as Error).message, true); }
        finally { setBusy(''); }
      }}>
        <p>{tr('Use the HTTPS MCP address from your Meta Ads connector. After saving it, check access and choose the ad account.', 'نشانی HTTPS سرویس MCP متا را وارد کنید. پس از ذخیره، دسترسی را آزمایش و حساب تبلیغاتی را انتخاب کنید.')}</p>
        <div className="form-grid">
          <Field label={tr('Meta Ads connector URL', 'نشانی سرویس اتصال متا')}><Input dir="ltr" type="url" required value={connector} onChange={e => setConnector(e.target.value)} placeholder="https://…/mcp" /></Field>
        </div>
        <div className="row wrap"><Button variant="primary" busy={busy === 'connector'} type="submit">{tr('Save connector', 'ذخیرهٔ اتصال')}</Button>
          {onOther ? <button className="linkish" type="button" onClick={onOther}>{tr('Connector with custom authentication', 'اتصال با روش احراز هویت سفارشی')}</button>
            : <a href="#/connections/other">{tr('Connector with custom authentication', 'اتصال با روش احراز هویت سفارشی')}</a>}</div>
      </form> : status && <div className="row wrap">
        <Button busy={busy === 'check'} disabled={!!busy && busy !== 'check'} onClick={async () => {
          setBusy('check');
          try {
            const result = await api<MetaConnectionState>(`/ws/${ws.id}/connections/meta-check`, { method: 'POST' });
            await reload();
            toast(!access?.read ? tr('Account reading is disabled.', 'خواندن حساب در پروژه خاموش است.') : result.status === 'connected' ? result.account_visible
              ? tr('The selected account is listed by Meta.', 'حساب انتخاب‌شده در فهرست متا دیده شد.')
              : tr('Connected. Access to the selected account is unconfirmed.', 'اتصال برقرار شد. دسترسی به حساب انتخاب‌شده هنوز تأیید نشده است.')
              : result.status === 'needs-auth' ? tr('Meta Ads requires authorization.', 'متا به مجوز دسترسی نیاز دارد.')
              : tr('The Meta Ads connection check could not complete.', 'آزمایش اتصال متا کامل نشد.'), !result.account_visible);
          } catch (e) { toast((e as Error).message, true); }
          finally { setBusy(''); }
        }}>{tr('Check connection', 'آزمایش اتصال')}</Button>
        {connection?.checked_at && <span className="small muted">{tr('Checked','آخرین بررسی')} {fmt.ago(connection.checked_at)}</span>}
      </div>}
      {status === 'needs-auth' && <Callout tone="warn">{tr('Authorize the configured connector, then run Check connection again.','مجوز سرویس را فعال و اتصال را دوباره آزمایش کنید.')}</Callout>}
      {status === 'connected' && access?.read && !connection?.account_visible && <Callout tone="warn">{accounts?.length
        ? tr('Choose and save an eligible ad account from the list for this project.', 'یک حساب از فهرست حساب‌های در دسترس انتخاب و ذخیره کنید.')
        : accounts ? tr('Meta returned no eligible ad accounts. Check access to this project’s account.', 'متا هیچ حساب مجازی برنگرداند. دسترسی به حساب این پروژه را بررسی کنید.')
        : tr('The connector did not return an account list. Check the connection again.', 'ابزار اتصال فهرست حساب‌ها را برنگرداند. اتصال را دوباره آزمایش کنید.')}</Callout>}
      {status && status !== 'not_configured' && <form className="form-grid" onSubmit={async e => {
        e.preventDefault(); setBusy('save');
        try {
          await api(`/workspaces/${ws.id}`, { method: 'PUT', body: { settings: { meta_account_id: account.trim(), meta_page_id: page.trim() } } });
          await Promise.all([reloadBoot(), reload()]); toast(tr('Meta Ads account saved.', 'حساب متا ذخیره شد.'));
        } catch (e) { toast((e as Error).message, true); }
        finally { setBusy(''); }
      }}>
        {accounts && accounts.length > 0 && <Field label={tr('Choose ad account', 'انتخاب حساب تبلیغاتی')}>
          <Select value={accounts.some(item => item.id === accountChoice) ? accountChoice : ''} onChange={e => { if (e.target.value) setAccount(e.target.value); }}
            options={[{ value: '', label: tr('Choose an account', 'انتخاب حساب') }, ...accounts.map(item => ({ value: item.id, label: `${item.name} (${item.id})` }))]} />
        </Field>}
        {(!accounts?.length || Boolean(account && !accounts.some(item => item.id === accountChoice))) &&
          <Field label={tr('Ad account ID', 'شناسهٔ حساب تبلیغاتی')}><Input dir="ltr" value={account} onChange={e => setAccount(e.target.value)} pattern="(?:act_)?[0-9]+" /></Field>}
        <Field label={tr('Facebook Page ID', 'شناسهٔ صفحهٔ فیسبوک')}><Input dir="ltr" value={page} onChange={e => setPage(e.target.value)} /></Field>
        <div><Button type="submit" variant="primary" busy={busy === 'save'} disabled={!!busy && busy !== 'save'}>{tr('Save account', 'ذخیرهٔ حساب')}</Button></div>
      </form>}
      {error && <Callout tone="warn">{error}</Callout>}
      {access && status !== 'not_configured' && <section aria-label={tr('Project Meta Ads permissions', 'مجوزهای متا در فضای کاری')}>
        <h3>{tr('Project permissions', 'مجوزهای فضای کاری')}</h3>
        <div className="form-grid" style={{ marginTop: 10 }}>
          <Field label={tr('Read','خواندن')} hint={tr("Allow this project's agents to read Meta Ads.",'اجازهٔ خواندن اطلاعات متا برای اعضای این پروژه')}><div className="row">
            <Toggle on={access.read} onChange={value => { void saveAccess('read', value); }} label={tr('Read Meta Ads in this project','خواندن اطلاعات متا در این پروژه')} disabled={!!busy} />
            <span>{access.read ? tr('On','روشن') : tr('Off','خاموش')}</span>
          </div></Field>
          <Field label={tr('Write after approval','اجرا پس از تأیید')} hint={tr('The operator needs read access to verify every change.','اپراتور برای بررسی نتیجهٔ هر تغییر به مجوز خواندن نیاز دارد.')}>
            <div className="row">{inline ? <ConfirmButton key={JSON.stringify([ws.id,ws.settings.meta_account_id,connection?.checked_at,access.write])}
              disabled={!!busy || access.legacy.broad || (!access.write && !accountReady)} busy={busy === 'permissions'}
              text={access.write ? tr('Disable editing','بستن دسترسی ویرایش') : tr('Enable editing','باز کردن دسترسی ویرایش')}
              label={ws.name + ' · ' + (ws.settings.meta_account_id ?? '') + ' · ' + tr('Change permission for the entire project? Each action still needs approval.', 'مجوز کل پروژه تغییر کند؟ هر اقدام همچنان تأیید جدا می‌خواهد.')}
              confirmLabel={tr('Confirm permission change','تأیید تغییر مجوز')} onConfirm={() => saveAccess('write', !access.write)} />
              : <Toggle on={access.write && !access.legacy.broad}
              onChange={value => { void saveAccess('write', value); }} label={tr('Write approved Meta changes in this project','اجرای تغییرات تأییدشدهٔ متا در این پروژه')} disabled={!!busy || access.legacy.broad} />}
              <span>{busy === 'permissions' ? tr('Saving…','در حال ذخیره…') : access.write && !access.legacy.broad ? tr('On','روشن') : tr('Off','خاموش')}</span></div>
          </Field>
        </div>
        <Callout tone={blocked ? 'warn' : undefined}>{lockText ?? tr('The operator can apply approved changes. New ads start paused or as unpublished drafts.', 'اپراتور می‌تواند تغییرات تأییدشده را اجرا کند. تبلیغ جدید در حالت توقف یا پیش‌نویس ساخته می‌شود.')}</Callout>
        {!inline && <a href="#/team">{tr('Manage individual agent permissions','مدیریت مجوز هر عضو تیم')}</a>}
      </section>}
    </div>
  </Card>;
}

