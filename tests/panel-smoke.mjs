// Exercise the compiled panel without inheriting local business data or model sign-ins.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';
import { isolatedEnv } from './isolated-env.mjs';

const probe = createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const port = probe.address().port;
await new Promise(resolve => probe.close(resolve));
const origin = 'http://127.0.0.1:' + port;
const dir = mkdtempSync(join(tmpdir(), 'aos-smoke-'));
const panel = spawn(process.execPath, ['server/index.ts'], { windowsHide: true,
  env: { ...isolatedEnv(dir), PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
let browser;
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Panel did not start')), 60000);
    panel.once('exit', code => { clearTimeout(timer); reject(new Error('Panel exited ' + code)); });
    panel.stdout.on('data', data => {
      if (String(data).includes('Shahkelid running')) { clearTimeout(timer); resolve(); }
    });
  });
  const executablePath = [process.env.AGENCY_BROWSER_PATH, chromium.executablePath(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome'].find(path => path && existsSync(path));
  browser = await chromium.launch({ executablePath, headless: true });
  const errors = [];
  for (const [locale, width, height] of [['en-US', 1366, 800], ['fa-IR', 375, 740]]) {
    const page = await browser.newPage({ locale, viewport: { width, height } });
    page.setDefaultTimeout(7500);
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (/Content Security Policy/i.test(m.text())) errors.push(m.text()); });
    page.on('response', r => { if (r.status() >= 400 && !r.url().endsWith('/claude/login/callback')) errors.push(r.status() + ' ' + r.url()); });
    if (locale === 'en-US') {
      for (const name of ['North Studio', 'روز روشن']) {
        const r = await page.request.post(origin + '/api/workspaces', { data: { name } });
        assert.ok(r.ok(), await r.text());
      }
    }
    let bootstrapReads=0, businessReads=0;
    page.on('request',r=>{
      if(r.url()===origin+'/api/bootstrap')bootstrapReads++;
      if(r.url()===origin+'/api/desk/businesses')businessReads++;
    });
    await page.addInitScript(()=>{
      const Stream=window.EventSource;
      window.EventSource=class extends Stream {
        constructor(...args){super(...args);window.testStream=this;}
      };
    });
    await page.goto(origin);
    await page.locator('.dh-title').waitFor();
    const screenshot = async id => {
      if (process.env.PANEL_SCREENSHOTS) await page.screenshot({ animations: 'disabled', path: join(process.env.PANEL_SCREENSHOTS, id + '-' + width + '.png') });
    };
    await page.locator('.dh-starters, .dh-turn').first().waitFor();
    await page.locator('.dh-access-state[data-state=off],.dh-access-state[data-state=on]').first().waitFor();
    assert.equal(await page.locator('.dh-access-state').count(),1);
    assert.equal(businessReads,1);
    await page.evaluate(()=>{
      window.sendTestRun=status=>window.testStream.dispatchEvent(new MessageEvent('message',{
        data:JSON.stringify({type:'run',id:'fixture-run',status})
      }));
      for(const status of ['queued','running','running']) window.sendTestRun(status);
    });
    await page.locator('.topbar .pulse.live').waitFor({state:'attached'});
    await page.evaluate(()=>window.sendTestRun('succeeded'));
    await page.locator('.topbar .pulse.live').waitFor({state:'detached'});
    assert.equal(bootstrapReads,1);
    console.log(locale,'one initial business read and no extra bootstrap reads for four run updates');
    await screenshot(locale === 'en-US' ? 'home' : 'history');
    const ws = (await (await page.request.get(origin + '/api/bootstrap')).json()).workspaces;
    if (locale === 'en-US') {
      const mobile = await browser.newPage({ locale: 'fa-IR', viewport: { width: 375, height: 740 } });
      await mobile.goto(origin);
      await mobile.locator('.dh-starters').waitFor();
      assert.match(await mobile.locator('.dh-title').innerText(), /مدیر آژانس/);
      if (process.env.PANEL_SCREENSHOTS) await mobile.screenshot({ animations: 'disabled', path: join(process.env.PANEL_SCREENSHOTS, 'home-375.png') });
      await mobile.close();
      const base = (w) => origin + '/api/ws/' + w.id + '/model-ranking';
      const change = async keys => assert.ok((await page.request.put(base(ws[1]) + '/fast', { data: { keys } })).ok());
      const custom = () => Promise.all(ws.map(async w => {
        const data = await (await page.request.get(base(w))).json();
        return data.tiers.find(t => t.id === 'fast').custom;
      }));
      await change(['api:custom:fixture']);
      assert.deepEqual(await custom(), [false, true, false]);
      await change([]);
      assert.deepEqual(await custom(), [false, false, false]);
    }
    assert.equal(await page.locator('.dk-composer select').count(), 0);
    await page.locator('.dh-scope-toggle').click();
    await page.locator('.dh-scope button').filter({ hasText: 'North Studio' }).click();
    await page.locator('.dh-scope button').filter({ hasText: 'روز روشن' }).click();
    await page.locator('.dh-done').click();
    {
      const trigger=page.locator('.dh-head .dh-access-btn');
      const panel=page.locator('#ad-write-panel');
      const read=async w=>(await page.request.get(origin+'/api/ws/'+w.id+'/edit-access')).json();
      const target=ws.find(w=>w.name==='North Studio');
      const other=ws.find(w=>w.name==='روز روشن');
      const initial=await read(target), unchanged=await read(other);
      await trigger.click();
      await panel.locator('select').selectOption(target.id);
      const box=panel.getByRole('checkbox');
      await box.waitFor();
      assert.equal(await box.count(),1);
      assert.equal(initial.metaOn||initial.googleOn,false,'a new business starts closed');
      for(const write of [true,false]) {
        const saved=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url()===origin+'/api/ws/'+target.id+'/edit-access');
        await box.click();
        assert.ok((await saved).ok());
        await page.waitForFunction(write=>{
          const item=document.querySelector('#ad-write-panel input[type=checkbox]');
          return item && !item.disabled && item.checked===write;
        },write,{timeout:5000});
        const access=await read(target);
        assert.deepEqual([access.metaOn,access.googleOn],[write,write],'one tick covers both platforms');
        assert.deepEqual(await read(other),unchanged);
        // Neither fixture business has an ad account: the panel says so for each platform and offers the way to connect.
        assert.equal(await panel.locator('.dh-access-row button.linkish').count(),2);
        if(write) await screenshot('ad-access');
        const bounds=await panel.boundingBox();
        assert.ok(bounds.x>=0 && bounds.x+bounds.width<=width+1);
        await page.keyboard.press('Escape');
        await panel.waitFor({state:'hidden'});
        assert.equal(await trigger.locator('.dh-access-state').getAttribute('data-state'),write?'on':'off');
        await trigger.click();
        await box.waitFor();
        assert.equal(await box.isChecked(),write);
      }
      // Each platform also has its own switch, which leaves the other one alone.
      for(const [name,field] of [['Meta Ads','metaOn'],['Google Ads','googleOn']]) for(const write of [true,false]) {
        const own=panel.locator('.dh-access-row[data-platform="'+name+'"]').getByRole('switch');
        const saved=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url()===origin+'/api/ws/'+target.id+'/edit-access');
        await own.click();
        assert.ok((await saved).ok());
        await trigger.locator('.dh-access-state[data-state='+(write?'mixed':'off')+']').waitFor();
        assert.equal(await own.getAttribute('aria-checked'),String(write));
        const access=await read(target);
        assert.deepEqual([access.metaOn,access.googleOn],[write&&field==='metaOn',write&&field==='googleOn'],name+' switches alone');
        if(write) await screenshot('ad-access-'+field);
      }
      assert.deepEqual(await read(other),unchanged);
      await page.locator('.dh-title').click();
      await panel.waitFor({state:'hidden'});
      // One platform changed elsewhere shows as partly on.
      for(const write of [true,false]){
        assert.ok((await page.request.put(origin+'/api/ws/'+target.id+'/edit-access',{data:{write,platform:'google_ads'}})).ok());
        await trigger.locator('.dh-access-state[data-state='+(write?'mixed':'off')+']').waitFor();
      }
      if(locale==='en-US') {
        const save=async id=>assert.ok((await page.request.put(origin+'/api/workspaces/'+target.id,{data:{settings:{google_ads_customer_id:id}}})).ok());
        const put=async write=>assert.ok((await page.request.put(origin+'/api/ws/'+target.id+'/edit-access',{data:{write}})).ok());
        await put(true);await save('1234567890');
        assert.equal((await read(target)).googleOn,true,'choosing the first account keeps the switch');
        await save('1234567891');
        assert.equal((await read(target)).googleOn,false,'another account needs the switch again');
        await save('');await put(false);
        await save('1234567890');
        assert.equal((await read(target)).googleOn,false,'choosing an account never turns the switch on');
        await save('');
      }
    }
    const composer = page.locator('.dk-composer textarea');
    // Both screenshot entry points should preview a photo without sending a message.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    const preview = page.locator('.dk-composer img');
    for (const method of ['file','paste']) {
      if (method === 'file') await page.locator('.dk-composer input[type="file"]').setInputFiles({name:'sample.png',mimeType:'image/png',buffer:png});
      else await composer.evaluate((el,bytes)=>{
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)],'sample.png',{type:'image/png'}));
        el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData:data}));
      },Array.from(png));
      await preview.waitFor();
      await page.locator('.dk-composer button[aria-label="Remove image"],.dk-composer button[aria-label="حذف عکس"]').click();
      await preview.waitFor({state:'detached'});
    }
    const send = async text => {
      await composer.fill(text);
      const request = page.waitForResponse(r => r.url().endsWith('/api/desk/dispatch'));
      await composer.press('Enter');
      const response = await request;
      assert.equal(response.status(), 200);
      assert.deepEqual(response.request().postDataJSON().business_ids, [ws[1].id, ws[2].id]);
    };
    const startStatus = performance.now();
    await send(locale === 'fa-IR' ? 'وضعیت' : 'Status');
    const answer = page.locator('.dh-turn.them .dk-them').last();
    await answer.filter({ hasText: locale === 'fa-IR' ? 'پایش فعال' : 'monitors on' }).waitFor();
    console.log(locale, 'local status rendered in', Math.round(performance.now()-startStatus), 'ms (browser + HTTP + UI)');
    assert.equal(await answer.getAttribute('dir'), locale === 'fa-IR' ? 'rtl' : 'ltr');
    assert.match(await answer.innerText(), /North Studio/);
    assert.doesNotMatch(await answer.innerText(), /My workspace/);
    const chatUrl = page.url();
    await screenshot('answer');
    await send(locale === 'fa-IR' ? 'وضعیت کمپین‌ها' : 'Show my campaigns');
    await answer.filter({hasText:'Meta Ads'}).waitFor();
    assert.match(await answer.innerText(),/Google Ads/);
    assert.doesNotMatch(await answer.innerText(),/My workspace/);
    assert.equal(await answer.locator('a[href="#/meta/campaigns/'+ws[2].id+'"]').count(),1);
    const onMobile = width < 600;
    await page.locator(onMobile ? '.dh-mobile:not(.dh-history-toggle)' : '.dh-new').click();
    await page.locator('.dh-starters').waitFor();
    await composer.fill('سلام');
    await composer.press('Enter');
    await answer.filter({ hasText: 'سلام!' }).waitFor();
    assert.notEqual(page.url(), chatUrl);
    assert.doesNotMatch(await answer.innerText(), /North Studio/);
    if (onMobile) await page.locator('.dh-history-toggle').click();
    const rail = page.locator(onMobile ? 'dialog .dh-history' : '.dh-rail');
    await rail.locator('input').fill('North Studio');
    const chatLink = rail.locator('a').filter({ hasText: locale === 'fa-IR' ? 'وضعیت' : 'Status' }).first();
    await chatLink.waitFor();
    await screenshot('history-open');
    await chatLink.click();
    await page.waitForURL(chatUrl);
    await page.reload();
    await answer.filter({ hasText: 'North Studio' }).waitFor();
    assert.match(await page.locator('.dh-scope-toggle').innerText(), /روز روشن/);
    assert.equal(await page.locator('.dh-turn.me').count(), 2);
    // Keep the browser offline from speech providers and models. Exercise the busy UI and the real stop route.
    const chatId = chatUrl.split('/').at(-1);
    const feedEndpoint = origin + '/api/desk/conversations/' + chatId;
    let simulating = true;
    await page.route(feedEndpoint, async intercepted => {
      const response = await intercepted.fetch();
      const json = await response.json();
      if (simulating) json.busy = [{ id: chatId, workspace_id: '*', name: '', partial: '' }];
      await intercepted.fulfill({ response, json });
    });
    await page.reload();
    const stop = page.locator('.dk-composer .dh-stop');
    await stop.waitFor();
    assert.equal(await page.locator('.dk-composer .dk-send').count(), 0);
    // What is written during a reply waits for it, and can be taken back.
    await composer.fill('Next question');
    await composer.press('Enter');
    await page.locator('.dh-queued').filter({ hasText: 'Next question' }).waitFor();
    assert.equal(await composer.inputValue(), '');
    await page.locator('.dh-queued button').click();
    assert.equal(await composer.inputValue(), 'Next question');
    await composer.fill('');
    await screenshot('busy');
    simulating = false;
    const stopped = page.waitForResponse(r => r.url() === feedEndpoint + '/stop');
    await stop.click();
    assert.ok((await stopped).ok());
    await stop.waitFor({ state: 'detached' });
    await page.unroute(feedEndpoint);
    // A background handoff survives the end of the chat reply and keeps the composer usable.
    const job = { id: 'fixture-task', name: 'North Studio', thread_id: 'fixture-thread', title: 'Meta Ads · Copy from existing',
      status: 'running', revision: true, step: 1, total: 2, agent_id: 'meta-builder', agent: 'Meta Ads Specialist',
      started_at: new Date(Date.now() - 65000).toISOString() };
    let buildAction;
    let resultInPersian = locale === 'fa-IR';
    await page.route(feedEndpoint, async intercepted => {
      const response = await intercepted.fetch();
      const json = await response.json();
      json.work = buildAction ? [] : [job];
      if (buildAction) json.recent.push({ id: 987650, name: job.name, thread_id: job.thread_id, workspace_id: ws[1].id,
        role: 'assistant', ts: new Date().toISOString(), text: resultInPersian ? 'نتیجهٔ بازبینی' : 'Review result',
        meta: { kind: 'finished', status: 'succeeded', pipeline_id: 'meta-clone', pipeline_run_id: job.id, build_action: buildAction,
          meta_status: resultInPersian ? 'دسترسی خواندن حساب انتخاب‌شدهٔ متا تأیید شد. مجوز اعمال تغییرات در این پروژه بسته است.'
            : 'Read access to the selected Meta Ads account was verified. Applying changes is blocked for this project.' } });
      await intercepted.fulfill({ response, json });
    });
    await page.reload();
    const task = page.locator('.dh-work .dh-job');
    await task.waitFor();
    assert.match(await task.innerText(), locale === 'fa-IR' ? /در حال اصلاح/ : /Revising/);
    assert.match(await task.innerText(), locale === 'fa-IR' ? /بعد از اصلاح، بازبینی نهایی/ : /Next: final review/);
    assert.ok(await task.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await stop.count(), 0);
    await composer.fill('Draft');
    assert.ok(await page.locator('.dk-composer .dk-send').isEnabled());
    await screenshot('specialist');
    Object.assign(job,{revision:false,step:2,agent_id:'meta-manager',agent:'Head of Paid Social'});
    await page.reload();
    await task.filter({hasText:locale==='fa-IR'?'بازبینی نهایی':'Final review'}).waitFor();
    assert.ok(await task.evaluate(el=>el.scrollWidth<=el.clientWidth));
    buildAction = 'none';
    const accessPath = '**/api/ws/' + ws[1].id + '/desk/meta-access';
    const access = { account:'act_123', checked:'sample', verified:true, write:false, canApply:false, decisions:0, build:'review' };
    let changes = 0;
    await page.route(accessPath, async route => {
      if (route.request().method() === 'PUT') {
        assert.deepEqual(route.request().postDataJSON(), { account:'act_123', checked:'sample', confirmed:true, write:true });
        changes++;
        access.write = access.canApply = true;
      }
      await route.fulfill({ json:access });
    });
    await page.reload();
    const outcome = page.locator('.dh-pill[data-result="none"]');
    await outcome.filter({ hasText: resultInPersian ? 'نسخهٔ جدید در متا ساخته نشد' : 'No copy created in Meta Ads' }).waitFor();
    assert.equal(await page.locator('.dh-account-check').count(),0);
    const controls = page.locator('.dk-meta-controls').filter({ hasText:'act_123' }).last();
    await controls.locator('.dk-build-state').filter({hasText:/Manager reviewing|مدیر در حال بازبینی/}).waitFor();
    const enable = controls.getByRole('button',{name:/Enable editing|باز کردن دسترسی ویرایش/});
    await enable.click();
    await controls.getByText(/Cancel|انصراف/).click();
    assert.equal(changes,0);
    await enable.click();
    await controls.getByText(/Confirm enabling|تأیید باز کردن دسترسی/).click();
    await controls.getByText(/Disable editing|بستن دسترسی ویرایش/).waitFor();
    assert.equal(changes,1);
    assert.ok(await controls.evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.unroute(accessPath);
    assert.equal(await task.count(), 0);
    if (locale === 'en-US') {
      // The result should also be clear in a Persian conversation on an English desktop.
      resultInPersian = true;
      await page.reload();
      await outcome.filter({ hasText: 'نسخهٔ جدید در متا ساخته نشد' }).waitFor();
      assert.doesNotMatch(await outcome.innerText(), /Completed/);
      await page.locator('.dk-meta-controls, .dk-meta-summary').last().waitFor();
      resultInPersian = false;
    }
    for (const [state,en,fa] of [['draft_verified','Draft saved · Unpublished','پیش‌نویس ثبت شد · منتشر نشده'],
        ['draft_unconfirmed','Draft save unconfirmed','ثبت پیش‌نویس تأیید نشد']]) {
      buildAction = state;
      await page.reload();
      await page.locator('.dh-pill[data-result="'+state+'"]').filter({hasText:locale==='fa-IR'?fa:en}).waitFor();
    }
    buildAction = 'proposed';
    await page.reload();
    await page.locator('.dh-pill[data-result="proposed"]').filter({ hasText: locale === 'fa-IR' ? 'منتظر تأیید شما' : 'Awaiting your approval' }).waitFor();
    await page.unroute(feedEndpoint);
    await page.reload();
    await composer.waitFor();
    await page.evaluate(() => {
      window.SpeechRecognition = class extends EventTarget {
        start() { window.recognitionLocale = this.lang; }
        abort() {}
      };
    });
    for (const [draft, expected] of [['سلام', 'fa-IR'], ['Hello', 'en-US']]) {
      await composer.fill(draft);
      await page.locator('.dk-voice[aria-pressed]').click();
      assert.equal(await page.evaluate(() => window.recognitionLocale), expected);
      await composer.press('Escape');
    }
    await send(locale === 'fa-IR' ? 'چه دسترسی‌هایی داری؟' : 'Check connections');
    await answer.filter({ hasText: 'Composio' }).waitFor();
    assert.doesNotMatch(await answer.innerText(), /My workspace/);
    await screenshot('access');
    await page.locator('.dh-connect button').filter({ hasText: 'North Studio' }).click();
    await page.locator('dialog .drawer-head').filter({ hasText: 'North Studio' }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('dialog').waitFor({ state: 'detached' });
    const channel = locale === 'fa-IR' ? 'meta-pulse' : 'gads-pulse';
    await send(locale === 'fa-IR' ? 'متا ادز را هر روز ساعت ۰۸:۳۰ بررسی کن' : 'Check Google Ads daily at 08:00');
    const pending = page.locator('.dk-panel-change button.primary');
    await pending.nth(1).waitFor();
    const schedules = () => Promise.all(ws.map(async w => {
      const result = await page.request.get(origin + '/api/ws/' + w.id + '/schedules');
      return (await result.json()).find(s => s.pipeline_id === channel).enabled;
    }));
    assert.deepEqual(await schedules(), [0, 0, 0]);
    await screenshot('schedule');
    await pending.first().click();
    await pending.nth(1).waitFor({ state: 'detached' });
    assert.deepEqual(await schedules(), [0, 1, 0]);
    await page.locator('.dk-panel-change').filter({ has: page.locator('button.primary') }).locator('button').last().click();
    await pending.waitFor({ state: 'detached' });
    await page.locator('.dh-overview').click();
    await page.locator('.dk-business-card').nth(2).waitFor();
    await screenshot('monitoring');
    if (locale === 'fa-IR') {
      await page.locator('.dk-business-card').filter({ hasText: 'North Studio' }).locator('.dk-alert-setup').click();
      await page.waitForURL('**/#/settings/ads');
      await page.waitForFunction(() => {
        const field = document.querySelector('#ads input');
        const nav = document.querySelector('main .section-nav');
        if (!field || !nav) return false;
        const rect = field.getBoundingClientRect();
        return rect.top >= nav.getBoundingClientRect().bottom && rect.bottom < innerHeight;
      });
      await page.locator('#ads input').first().fill('Fixture conversion');
      await page.locator('#ads').getByLabel('افزایش هزینهٔ هر نتیجه (درصد)', {exact:true}).fill('15');
      await page.getByText('برای هشدار هزینهٔ هر نتیجه، هزینهٔ هدف هر سرنخ را وارد کنید.').waitFor();
      await page.locator('#ads').getByPlaceholder('مثلاً ۴۵ دلار').fill('30');
      await screenshot('alerts');
      const saved = page.waitForResponse(r => r.url().endsWith('/api/workspaces/' + ws[1].id) && r.request().method() === 'PUT');
      await page.getByRole('button', { name: 'ذخیرهٔ تغییرات' }).click();
      assert.equal((await saved).status(), 200);
      const refreshed = (await (await page.request.get(origin + '/api/bootstrap')).json()).workspaces;
      assert.deepEqual(refreshed.map(w => w.settings.alert_cost_pct), [undefined, 15, undefined]);
      await page.goto(origin + '/#/desk');
      await page.locator('.dh-title').waitFor();
    } else await page.keyboard.press('Escape');
    await page.locator('.dk-business-card').first().waitFor({ state: 'detached' });
    assert.equal(await page.locator('.side a[href*="approvals"], .dh-review').count(), 0);
    await page.goto(origin + '/#/approvals/all');
    await page.waitForURL('**/#/desk');
    await page.locator('.dh-title').waitFor();
    const briefs = origin + '/api/ws/' + ws[1].id + '/campaigns';
    if (locale === 'en-US') {
      const created = await page.request.post(briefs, {data:{platform:'meta', name:'Local spring offer',config:{daily_budget:65}}});
      assert.ok(created.ok());
      const ref = (await created.json()).id;
      for (const workflow of ['meta-build','gads-build','meta-clone']) {
        const stopped = await page.request.post(origin+'/api/ws/'+ws[1].id+'/pipelines/'+workflow+'/run',{data:{params:{campaign_id:ref}}});
        assert.equal(stopped.status(),400);
        assert.match((await stopped.json()).error,/brief|copy request/);
      }
      const invalid = await page.request.put(briefs.replace(ws[1].id,ws[2].id)+'/'+ref+'/archive',{data:{archived:true}});
      assert.equal(invalid.status(),400);
      for (const archived of [true,false]) {
        assert.ok((await page.request.put(briefs+'/'+ref+'/archive',{data:{archived}})).ok());
        assert.equal(!!(await (await page.request.get(briefs)).json())[0].archived_at,archived);
      }
      assert.ok((await page.request.post(briefs, {data:{platform:'meta',name:'Test copy',config:{
        mode:'clone', source_ref:'Local spring offer', objective:'Leads',
        changes:{objective:'Awareness',locations:'Test region', daily_budget:17},
      }}})).ok());
    }
    await page.route('**/api/ws/*/paid/meta', async route => {
      const result = await route.fetch();
      const board = await result.json();
      assert.equal(board.snapshot,null);
      board.account = '…1234';
      board.via = 'Meta Ads';
      board.snapshot = {at:new Date().toISOString(),via:board.via,rows:[
        {id:'123450',name:'Spring search',state:'ACTIVE',spend:321,results:0,currency:'USD',impressions:4567,clicks:82},
        {id:'123451',name:'Local summer offer',state:'PAUSED',spend:142,results:4,currency:'USD',impressions:1201,clicks:28},
      ]};
      await route.fulfill({response:result,json:board});
    });
    if (locale==='en-US') {
      const fixture=new DatabaseSync(join(dir,'data','agency.db'));
      const statement=fixture.prepare("INSERT INTO metric_daily VALUES (?,'meta',?,?,?)");
      fixture.exec('BEGIN');
      for (let i=0;i<60;i++) {
        const day=new Date(Date.UTC(2026,1,1+i)).toISOString().slice(0,10);
        statement.run(ws[1].id,day,'spend',80+i%5*5+i);
        statement.run(ws[1].id,day,'results',4+i%6);
        fixture.prepare("INSERT INTO metric_daily VALUES (?,'google_ads',?,'cost',?)").run(ws[1].id,day,160+Math.round(30*Math.sin(i/5)));
        fixture.prepare("INSERT INTO metric_daily VALUES (?,'google_ads',?,'conversions',?)").run(ws[1].id,day,7+i%4);
      }
      fixture.prepare("INSERT INTO reports(id,workspace_id,agent_id,department,title,summary,markdown,created_at) VALUES ('archived_report',?,'creative-scout','creative','Archive test','Historical source','Earlier body',?)").run(ws[1].id,new Date().toISOString());
      fixture.prepare("INSERT INTO reports(id,workspace_id,agent_id,department,title,summary,markdown,created_at) VALUES ('fixture_report',?,'meta-builder','meta','Performance summary','Check attribution','Sample body',?)").run(ws[1].id,new Date().toISOString());
      fixture.exec('COMMIT');fixture.close();
    }
    const paths = ['desk', 'desk/business/' + ws[1].id, 'approvals', 'connections', 'connections/models',
      'connections/google-ads', 'connections/meta-ads', 'connections/gsc', 'seo', 'meta', 'meta/campaigns', 'meta/briefs', 'google', 'google/campaigns', 'google/briefs', 'reports', 'reports/live', 'reports/agents','reports/agents/meta-builder','reports/library','connections/crm','hq',
      'activity', 'team', 'team/schedules', 'team/scores', 'team/tests', 'settings'];
    for (const path of paths) {
      if(path==='reports/live'){
        await page.route('**/api/ws/*/paid/*/report',route=>{
          const {days}=route.request().postDataJSON();
          const platform=route.request().url().includes('/meta/')?'meta':'google_ads';
          const a={id:'501',campaign:'501',campaignName:'Quote enquiries',name:'Quote enquiries',goal:'leads',event:'Lead',currency:'AUD',state:'ACTIVE',
            spend:420,clicks:125,impressions:4500,results:0,value:null,purchases:null,messages:null,leads:0};
          const b={...a,name:'Store enquiries',campaignName:'Store enquiries',id:'502',campaign:'502',spend:240,results:13,leads:13};
          const read={at:new Date().toISOString(),period:days===1?'today':'last_'+days+'d',via:platform==='meta'?'Meta Ads':'Google Ads',
            campaigns:[a,b],sets:[{...a,id:'901',name:'Suburb test',results:7,leads:7},{...b,id:'902',name:'Centre test'}],previous:days===1?null:[{...a,results:10,leads:10},{...b,spend:220}],priorPeriod:'Previous week',
            ads:[{...a,id:'701',name:'Free consultation',copy:'Book an appointment'},{...b,id:'702',name:'Visit the showroom'}],adsIncomplete:false};
          const decisions=days===1?undefined:{dates:{prior:'2026-03-01',end:'2026-03-14',zone:'UTC'},account:'1234',lag:'2',columns:'day,platform,account,campaign,currency,leads,qualified,sales,revenue,closed',
            items:[{id:'501',currency:'AUD',reason:'coverage'},{id:'502',currency:'AUD',reason:'quality',drift:-0.2,factors:{auction:1,click:1,conversion:0.8},
            crm:{days:7,closed:7,metrics:{leads:13,qualified:8,sales:2,revenue:720,cpql:30,cac:120,roas:3}}}]};
          return route.fulfill({json:{platform,available:true,account:'…1234',read,cached:true,decisions}});
        });
      }
      if(path==='connections/models'){
        await page.route('**/api/ws/*/model-routing',route=>route.fulfill({json:[
          {id:'desk-fast',provider:'openai',model:'demo-model',name:'Quick task',reason:'Sample'},
          {id:'desk-deep',provider:'openai',model:'demo-model',name:'Analysis',reason:'Sample'},
        ]}));
        await page.route('**/api/ws/*/model-routing/check',route=>{
          assert.deepEqual(route.request().postDataJSON(),{role:'desk-fast',model:'demo-model',provider:'openai'});
          return route.fulfill({json:{model:'demo-model',ms:1250,input:123,output:15}});
        });
      }
      await page.goto(origin + '/#/' + path);
      await page.locator('main .dk, main .page').first().waitFor();
      await page.waitForTimeout(300);
      await page.waitForFunction(() => document.querySelector('main').innerText.trim(), null, { timeout: 8000 }).catch(() => {});
      const layout = await page.evaluate(() => {
        const el = document.querySelector('main');
        return [document.documentElement.scrollWidth, el.scrollWidth - el.clientWidth, el.innerText.trim().length];
      });
      if (layout[0] > width + 1 || layout[1] > 1 || !layout[2]) errors.push([locale, path, layout]);
      await screenshot(path.replaceAll('/', '-'));
      if(path==='meta'||path==='google'){
        const target='**/api/ws/*/pipelines/'+(path==='meta'?'meta':'gads')+'-investigate/run';
        const question=page.locator('#paid-question');
        const launch=question.locator('xpath=ancestor::section[1]').getByRole('button');
        const instruction='Compare two completed periods for campaign 123.';
        let requested=false;
        await page.route(target,route=>{
          assert.deepEqual(route.request().postDataJSON(),{instruction});
          requested=true;
          return route.fulfill({json:{id:'demo-investigation'}});
        });
        await question.waitFor();
        assert.ok(await launch.isDisabled());
        await question.fill(instruction);
        await Promise.all([page.waitForResponse(r=>r.url().endsWith('-investigate/run')),launch.click()]);
        await question.locator('xpath=ancestor::section[1]').locator('[role=status]').filter({hasText:/Started|شروع شد/}).waitFor();
        assert.ok(requested&&await launch.isDisabled());
        await page.unroute(target);
      }
      if (path === 'desk' && width > 1000) {
        const look = () => page.evaluate(() => [document.documentElement.lang, document.documentElement.dataset.theme]);
        const [language, theme] = await look();
        await page.locator('.topbar .theme-btn').click();
        assert.notEqual((await look())[1], theme);
        await screenshot('theme');
        await page.locator('.topbar .theme-btn').click();
        assert.equal((await look())[1], theme);
        await page.locator(`.topbar .lang-switch [lang=${language === 'fa' ? 'en' : 'fa'}]`).click();
        assert.notEqual((await look())[0], language);
        await page.locator(`.topbar .lang-switch [lang=${language}]`).click();
        assert.equal((await look())[0], language);
        // “/” lists what can be asked; choosing fills the box and sends nothing.
        await composer.fill('/');
        await page.locator('.dh-ideas [role=option]').first().waitFor();
        await composer.press('ArrowDown');
        await composer.press('Enter');
        await page.locator('.dh-ideas').waitFor({ state: 'detached' });
        assert.ok((await composer.inputValue()).length > 5);
        await composer.fill('');
        await page.locator('.dh-rail-head button').click();
        assert.equal(await page.locator('.dh-rail').count(), 0);
        await page.locator('.dh-glance .dh-desktop').click();
        await page.locator('.dh-rail').waitFor();
      }
      if (path.startsWith('desk/business/')) {
        await page.locator('.dh-starters').waitFor();
        assert.match(await page.locator('.dh-scope-toggle').innerText(), /North Studio/);
        await composer.fill('از چه مدلی استفاده میکنی؟');
        const ask = page.waitForResponse(r => r.url().endsWith('/api/desk/dispatch'));
        await composer.press('Enter');
        assert.deepEqual((await ask).request().postDataJSON().business_ids, [ws[1].id]);
        await answer.filter({ hasText: 'مدل' }).waitFor();
        await page.reload();
        await answer.filter({ hasText: 'مدل' }).waitFor();
        assert.match(await page.locator('.dh-scope-toggle').innerText(), /North Studio/);
      }
      if(path==='reports'){
        await page.locator('.rp-metric').first().waitFor();
        await page.locator('.mp-platforms .src-organic').click();
        await page.locator('.rp-empty').waitFor();
        await page.locator('.mp-platforms .src-all').click();
        await page.locator('.rp > header button').last().click();
        const form=page.locator('.rp-form');
        await form.locator('textarea').fill('Increase sales');
        await form.locator('input[maxlength="160"]').fill('Qualified lead');
        await form.locator('input[maxlength="3"]').fill('EUR');
        await form.locator('select').first().selectOption('roas');
        await form.locator('input[type=number]').fill('2');
        await form.locator('button[type=submit]').click();
        await page.locator('.rp-objective').filter({hasText:'Increase sales'}).waitFor();
        const people=(await (await page.request.get(origin+'/api/bootstrap')).json()).workspaces;
        assert.equal(people[1].settings.report_profile.metric,'roas');
        assert.equal(people[1].settings.ads_conversion_event,'Qualified lead');
        assert.equal(people[2].settings.report_profile,undefined);
        await page.locator('.rp > header button').filter({hasText:'CRM'}).click();
        const lines=Array.from({length:60},(_,i)=>{
          const day=new Date(Date.UTC(2026,1,1+i)).toISOString().slice(0,10);
          return [day+',meta,'+(8+i%6)+','+(2+i%3)+','+(530+i*2),day+',google_ads,'+(7+i%4)+','+(1+i%3)+','+(720+i%5*60),day+',offline,'+(4+i%4)+','+(1+i%2)+','+(490+i%9*70)];
        }).flat();
        await form.locator('textarea').fill(['date,channel,leads,sales,revenue',...lines].join('\n'));
        await form.locator('button[type=submit]').click();
        await page.locator('.rp-priority').first().waitFor();
        if(process.env.PANEL_SCREENSHOTS) await page.locator('.toast').first().waitFor({state:'hidden'});
        await page.locator('.mp-stack').first().waitFor();
        // Back to the system's colours, as a new browser starts.
        await page.evaluate(()=>window.dispatchEvent(new CustomEvent('agency:appearance',{detail:{theme:'system'}})));
        for(const colorScheme of ['dark','light']){
          await page.emulateMedia({colorScheme});
          await page.locator('html[data-theme="'+colorScheme+'"]').waitFor();
          const followsPanel=await page.locator('.mp').evaluate(el=>{
            const root=getComputedStyle(document.documentElement), report=getComputedStyle(el);
            return report.colorScheme===root.colorScheme && ['--accent','--bg','--raised','--ink'].every(key=>report.getPropertyValue(key)===root.getPropertyValue(key));
          });
          assert.ok(followsPanel, 'Report must follow the panel in '+colorScheme+' mode');
          await screenshot(colorScheme==='dark'?'performance-dark':'performance');
        }
        await page.locator('.mp>header button[aria-pressed]').click();
        await page.locator('.mp-wide').waitFor();
        await screenshot('expanded');
        await page.locator('.mp>header button[aria-pressed]').click();
        await page.locator('.mp-fields select').last().selectOption('custom');
        assert.equal(await page.locator('.mp-fields input').count(),4);
        await page.locator('.mp-fields select').last().selectOption('previous');
        await page.locator('.mp-platforms .src-offline').click();
        await page.locator('.mp-platforms .src-offline[aria-pressed=true]').waitFor();
      }
      if(path==='reports/live'){
        const cards=page.locator('.la-grid .rp-metric');
        await cards.first().waitFor();
        assert.match(await page.locator('.la-matched').innerText(),/CPA/);
        assert.match(await page.locator('.la-cohorts').innerText(),/CAC 120/);
        await page.locator('.la-cohorts summary').click();
        assert.ok(await page.locator('.la-cohorts input[type=file]').isVisible());
        await page.locator('.la-cohorts summary').click();
        assert.equal(await page.locator('.la-sets tbody tr').count(),2);
        await page.locator('.la-shares summary').click();
        assert.equal(await page.locator('.la-share').count(),2);
        await page.locator('.la-shares summary').click();
        assert.equal(await page.locator('.la-ad-warning').count(),1);
        await page.locator('.la-ranking').scrollIntoViewIfNeeded();
        await screenshot('ad-ranking');
        await page.locator('.rp > header').scrollIntoViewIfNeeded();
        assert.equal(await cards.count(),5);
        assert.equal(await page.locator('.la-findings article').count(),1);
        const search=page.locator('.la-ranking input[type=search]');
        await search.fill('showroom');
        assert.equal(await page.locator('.la-ranking .la-entity').count(),1);
        await search.fill('');
        await page.locator('.la-ranking .la-scroll th button').first().click();
        assert.match(await page.locator('.la-ranking .la-entity').first().innerText(),/showroom/);
        await page.locator('.la-findings button').first().click();
        await page.locator('.la-campaign').selectOption('501');
        assert.equal(await page.locator('.la-ranking .la-entity').count(),1);
        const target='**/api/ws/*/pipelines/performance-audit/run';
        let sent;
        await page.route(target,route=>{
          sent=route.request().postDataJSON().params;
          return route.fulfill({json:{id:'demo-audit'}});
        });
        await page.locator('.la-analyst input').last().check();
        await page.locator('.la-audit').click();
        await page.waitForTimeout(300);
        assert.equal(sent.delegate,true);
        assert.equal(sent.focus_id,'501');
        await page.unroute(target);
        await page.locator('.la-days').selectOption('1');
        await page.locator('.la-source').filter({hasText:/Today|امروز/}).waitFor();
        assert.equal(await page.locator('.la-findings article').count(),0);
        await page.unroute('**/api/ws/*/paid/*/report');
      }
      if(path==='reports/agents'){
        assert.equal(await page.locator('.rp-person').count(),11);
        await page.locator('.rp-archive summary').click();
        await page.locator('.rp-archive button').first().click();
        await page.locator('.rp-entry').filter({hasText:'Archive test'}).waitFor();
        await page.locator('.rp-controls button').first().click();
        await page.locator('.rp-person').first().click();
        await page.locator('.rp-entry').first().waitFor();
        await page.locator('.rp-entry').first().click();
        await page.locator('dialog').filter({hasText:'Performance summary'}).waitFor();
        await page.keyboard.press('Escape');
      }
      if(path==='connections/crm') await page.locator('.crm-setup').waitFor();
      if(path==='meta'||path==='google'){
        await page.locator('.pa-prep').waitFor();
        assert.equal(await page.locator('.pa-prep a[href="#/settings/limits"]').count(),2);
        const toggle=page.locator('.ad-edit-control [role=switch]');
        await toggle.waitFor();
        assert.equal(await toggle.getAttribute('aria-checked'),'false');
        await toggle.click();
        await page.locator('.ad-edit-control [aria-checked=true]').waitFor();
        const field=path==='meta'?'metaOn':'googleOn';
        for(const [i,w] of ws.entries()) {
          const locks=await (await page.request.get(origin+'/api/ws/'+w.id+'/edit-access')).json();
          if(i===1||i===2)assert.equal(locks[field],i===1);
        }
        await toggle.click();
        await page.locator('.ad-edit-control [aria-checked=false]').waitFor();
      }
      if (path === 'meta/campaigns') {
        await page.locator('.pa-search input').fill('summer');
        assert.equal(await page.locator('.pa-ad').count(),1);
        await page.locator('.pa-ad').click();
        await page.locator('.pa-detail button').click();
        await page.locator('.dh-starters').waitFor();
        assert.match(await composer.inputValue(),/123451/);
        assert.match(await page.locator('.dh-scope-toggle').innerText(),/North Studio/);
      }
      if (path === 'meta/briefs') {
        const copy = page.locator('.pa-brief').filter({hasText:'Test copy'});
        await copy.waitFor();
        assert.match(await copy.innerText(), /Awareness/);
        assert.match(await copy.innerText(), /Test region/);
        assert.match(await copy.locator('.pa-budget').innerText(), /17/);
        await copy.getByRole('button',{name:/Edit brief|ویرایش طرح/}).click();
        const changes = page.locator('dialog textarea').first();
        assert.match(await changes.inputValue(), /Awareness/);
        await page.keyboard.press('Escape');
        await page.locator('dialog').waitFor({state:'detached'});
      }
      if (path === 'google/campaigns') await page.locator('.pa-callout').waitFor();
      if(path.startsWith('desk/business/')){
        await composer.fill(locale==='en-US'?'Performance report':'گزارش عملکرد');
        await composer.press('Enter');
        await page.locator('a[href="#/reports/business/'+ws[1].id+'"]').last().waitFor();
        await composer.fill(locale==='en-US'?'Connect GoHighLevel':'سی آر ام هاب اسپات رو وصل کن');
        await composer.press('Enter');
        await page.locator('.crm-setup').waitFor();
        assert.equal(await page.locator('.crm-setup button[aria-pressed=true]').innerText(),locale==='en-US'?'GoHighLevel':'HubSpot');
        assert.match(await page.locator('.crm-setup').innerText(),/North Studio/);
        await screenshot('crm-chat');
        if(locale==='en-US'){
          await composer.fill('Check lead quality and real sales');
          await composer.press('Enter');
          await page.getByText(/There are no recorded sales cohorts/).last().waitFor();
        }
        await composer.fill(locale==='en-US'?'Set up this business':'راه‌اندازی بیزینس');
        await composer.press('Enter');
        await page.getByText(/Setup checklist|چک‌لیست راه‌اندازی/).last().waitFor();
        await screenshot('onboarding');
      }
      if (path === 'connections/models') {
        await page.locator('.model-check').click();
        await page.locator('.model-route-list [role=status]').filter({hasText:'123'}).waitFor();
        await page.unroute('**/api/ws/*/model-routing/check');
        await page.unroute('**/api/ws/*/model-routing');
        for (const id of ['chatgpt', 'claude', 'openai-api', 'claude-api', 'gemini-api', 'openrouter-api', 'custom']) assert.equal(await page.locator(`[data-source="${id}"]`).count(), 1, id);
        const openAi = page.locator('[data-source="openai-api"]');
        await openAi.locator('> summary').click();
        await openAi.locator('input[type=password]').waitFor();
        await openAi.locator('> summary').click();
        const other = page.locator('[data-source="custom"]');
        await other.locator('> summary').click();
        await other.locator('select').selectOption({ label: 'DeepSeek' });
        assert.equal(await other.locator('input[type=url]').inputValue(), 'https://api.deepseek.com/v1');
        // The code Claude shows is accepted under the link, and a refused code is explained.
        const claude = page.locator('[data-source="claude"]');
        let pasted;
        await page.route('**/api/claude/oauth-status', route => route.fulfill({ json: { known: true, logged_in: pasted === 'demo#good', method: pasted === 'demo#good' ? 'claude.ai' : 'none', signing_in: true } }));
        await page.route('**/api/claude/login', route => route.fulfill({ json: { started: true, url: 'https://claude.ai/oauth/authorize?demo' } }));
        await page.route('**/api/claude/login/callback', route => { pasted = route.request().postDataJSON().value; return route.fulfill(pasted === 'demo#good' ? { json: { connected: true } } : { status: 400, json: { error: 'refused' } }); });
        await page.reload();
        await claude.locator('> summary').click();
        await claude.locator('button.primary').click();
        await claude.locator('form input').fill('demo#old');
        await claude.locator('form button').click();
        await page.getByText('refused').first().waitFor();
        await screenshot('connections-models-code');
        await claude.locator('form input').fill('demo#good');
        await claude.locator('form button').click();
        await claude.locator('.connection-state.ready').waitFor();
        for (const u of ['**/api/claude/oauth-status', '**/api/claude/login', '**/api/claude/login/callback']) await page.unroute(u);
        const provider = page.locator('main .connection-controls .form-grid select:has(option[value=auto])').first();
        await provider.selectOption('custom');
        await page.locator('main input[type=url]:visible').first().waitFor();
        await page.locator('main input[type=password]:visible').first().waitFor();
        await provider.selectOption('gemini');
        await page.getByText(/Vertex AI/).first().waitFor();
        await page.locator('main input[placeholder="my-cloud-project"]').waitFor();
        await provider.selectOption('auto');
      }
    }
    const sample = 'approval_'+width;
    const fixture = new DatabaseSync(join(dir,'data','agency.db'));
    try {
      const payload = JSON.stringify({execution:'api',currency:'USD',entity:{level:'campaign',id:'9842',name:'Local summer offer'},
        changes:[{field:'daily_budget',from:'50',to:'55'}],
        steps:[{order:1,tool:'ads_update_entity',description:'Adjust budget',params:{ad_account_id:'12345',entity_id:'9842',fields:{daily_budget:5500}}}]});
      const hash = createHash('sha256').update(payload).digest('hex').slice(0,16);
      fixture.prepare(`INSERT INTO actions(id,workspace_id,agent_id,department,platform,type,title,why,outcome,risk,payload,hash,created_at)
        VALUES(?,?,'meta-optimiser','meta','meta','update_budget','Local summer offer','Sample evidence','Verify cost per result','medium',?,?,?)`)
        .run(sample,ws[1].id,payload,hash,new Date().toISOString());
      await page.goto(origin+'/#/desk/business/'+ws[1].id);
      await page.locator('.dh-starters').waitFor();
      const checkStatus = async (text,title='Local summer offer') => {
        const asking = page.waitForResponse(r => r.url().endsWith('/api/desk/dispatch'));
        await composer.fill(text);
        await page.locator('.dk-composer .dk-send:enabled').waitFor();
        await composer.press('Enter');
        const reply = await asking;
        assert.ok(reply.ok());
        assert.deepEqual(reply.request().postDataJSON().business_ids,[ws[1].id]);
        await page.locator('.dh-turn.them').last().locator('.dcard.proposed').filter({hasText:title}).waitFor();
      };
      await checkStatus(locale === 'fa-IR' ? 'چی منتظر تأیید منه؟' : 'Show decisions waiting for me');
      await checkStatus(locale === 'fa-IR' ? 'وضعیت' : 'Status');
      const card=page.locator('.dcard.proposed').filter({hasText:'Local summer offer'});
      await page.locator('.dh-turn.them').nth(1).locator('.dcard.proposed').filter({hasText:'Local summer offer'}).waitFor();
      await page.locator('.dh-turn.them').first().locator('.dcard').waitFor({state:'detached'});
      assert.equal(await card.count(),1);
      assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await card.locator('.approval-value').filter({hasText:'55'}).waitFor();
      await card.locator('button.edit').click();
      await page.locator('dialog input').fill('57.25');
      await page.locator('dialog .drawer-foot .primary').click();
      await card.locator('.approval-value').filter({hasText:/57\.25\s*USD/}).waitFor();
      await screenshot('proposal');
      assert.equal((await page.request.post(origin+'/api/actions/'+sample+'/decide',{data:{decision:'approve',hash}})).status(),409);
      const pending=page.waitForResponse(r=>r.url().endsWith('/'+sample+'/decide'));
      await card.locator('.dcard-foot .primary').click();
      assert.equal((await pending).status(),200);
      await page.locator('.dh-turn.them .dcard.approved').filter({hasText:'Local summer offer'}).first().waitFor();
      assert.equal(await card.count(),0);
      assert.match(page.url(), /#\/desk\//);
      const updated=fixture.prepare('SELECT * FROM actions WHERE id=?').get(sample);
      assert.equal(updated.status,'approved');
      assert.equal(updated.exec_run_id,null);
      assert.equal(JSON.parse(updated.payload).steps[0].params.fields.daily_budget,5725);
      {
        // Approved nine minutes ago, started 20 seconds ago: the card counts from the start, then keeps the result.
        const runId='apply_'+width, ago=s=>new Date(Date.now()-s*1000).toISOString();
        fixture.prepare("INSERT INTO runs(id,workspace_id,agent_id,trigger,mode,status,action_id,created_at,started_at) VALUES(?,?,'executor','approval','execute','running',?,?,?)")
          .run(runId,ws[1].id,sample,ago(20),ago(20));
        fixture.prepare("UPDATE actions SET status='executing',exec_run_id=?,decided_at=? WHERE id=?").run(runId,ago(540),sample);
        await page.reload();
        const live=page.locator('.dh-turn.them .dcard.executing').filter({hasText:'Local summer offer'});
        await live.locator('[data-applying]').waitFor();
        assert.doesNotMatch(await live.innerText(),/9 min|۹ دقیقه|9 دقیقه/);
        await screenshot('applying');
        fixture.prepare("UPDATE actions SET status='done',applied_at=?,result=? WHERE id=?")
          .run(ago(0),JSON.stringify({success:true,summary:'Verified daily budget 57.25',verification:'Confirmed by live read-back.'}),sample);
        await page.reload();
        const finished=page.locator('.dh-turn.them .dcard.done').filter({hasText:'Local summer offer'});
        await finished.locator('.callout.good').filter({hasText:/Done and confirmed|انجام شد و در حساب تأیید شد/}).waitFor();
        await screenshot('applied');
        fixture.prepare("UPDATE actions SET status='approved',exec_run_id=NULL,applied_at=NULL,result=NULL WHERE id=?").run(sample);
        fixture.prepare('DELETE FROM runs WHERE id=?').run(runId);
      }
      await page.goto(origin+'/#/approvals/approved/meta/'+sample);
      await page.locator('.dcard.approved .primary:disabled').first().waitFor();
      fixture.prepare("UPDATE actions SET status='done' WHERE id=? AND status='approved'").run(sample);
      const reviewId = 'plan_'+width;
      const planName='Spring plan '+width;
      const plan = JSON.stringify({execution:'manual',review_only:true,entity:{name:planName},steps:[]});
      const version = createHash('sha256').update(plan).digest('hex').slice(0,16);
      fixture.prepare(`INSERT INTO actions(id,workspace_id,agent_id,department,platform,type,title,why,outcome,risk,payload,hash,created_at)
        VALUES(?,?,'seo-editor','seo','content','review',?,'Sample reason','Review only','medium',?,?,?)`)
        .run(reviewId,ws[1].id,planName,plan,version,new Date().toISOString());
      await page.goto(origin+'/#/approvals/proposed/seo/'+reviewId);
      await page.reload();
      const reviewCard = page.locator('.dcard.proposed').filter({hasText:planName});
      const planDecision = page.waitForResponse(r=>r.url().endsWith('/'+reviewId+'/decide'));
      await reviewCard.getByRole('button',{name:/Approve plan only|تأیید فقط طرح/}).click();
      assert.equal((await planDecision).status(),200);
      await page.goto(origin+'/#/approvals/approved/seo/'+reviewId);
      const approved = page.locator('.dcard.approved').filter({hasText:planName});
      await approved.locator('.decision-effect').filter({hasText:/Plan approved|طرح تأیید شد/}).waitFor();
      assert.equal(await approved.locator('.dcard-foot .btn').count(),0);
      assert.equal((await page.request.post(origin+'/api/actions/'+reviewId+'/done',{data:{}})).status(),409);
      assert.equal(fixture.prepare('SELECT exec_run_id FROM actions WHERE id=?').get(reviewId).exec_run_id,null);
      const parentId='parent_'+width;
      const parent=JSON.stringify({execution:'api',currency:'USD',steps:[{order:1,tool:'ads_create_campaign',params:{
        ad_account_id:'12345',campaign_name:'Fixture launch',campaign_daily_budget:1800,objective:'OUTCOME_AWARENESS',buying_type:'AUCTION'}}]});
      fixture.prepare(`INSERT INTO actions(id,workspace_id,agent_id,department,platform,type,title,why,outcome,risk,payload,hash,created_at)
        VALUES(?,?,'meta-builder','meta','meta','duplicate_structure','Fixture launch','Verify objective','Start paused','medium',?,?,?)`)
        .run(parentId,ws[1].id,parent,createHash('sha256').update(parent).digest('hex').slice(0,16),new Date().toISOString());
      await page.goto(origin+'/#/approvals/proposed/meta/'+parentId);
      await page.reload();
      const parentCard=page.locator('.dcard.proposed').filter({hasText:'Fixture launch'});
      await parentCard.getByRole('button',{name:/Approve campaign only|تأیید ساخت فقط کمپین/}).waitFor();
      assert.match(await parentCard.locator('.decision-scope').innerText(),/no ad sets or ads|بدون ادست و آگهی/);
      assert.match(await parentCard.locator('.decision-scope').innerText(),/USD/);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      fixture.prepare("DELETE FROM actions WHERE id=? AND status='proposed'").run(parentId);
      const searchId='search_'+width;
      const search=JSON.stringify({execution:'api',google_customer:'1234567890',currency:'EUR',google_search:{
        name:'Search preview',daily_budget:'45',locations:['2276'],languages:['1001'],bidding:{strategy:'MAXIMIZE_CONVERSIONS'},
        negatives:[{text:'jobs',match:'PHRASE'}],groups:[{name:'Service',keywords:[{text:'assembly',match:'EXACT'}],
          ads:[{headlines:['Local service','Get a quote','Contact us'],descriptions:['Meet the team','Read the guide'],final_url:'https://demo.example/service'}]}]}});
      fixture.prepare(`INSERT INTO actions(id,workspace_id,agent_id,department,platform,type,title,why,outcome,risk,payload,hash,created_at)
        VALUES(?,?,'gads-builder','google','google_ads','create_campaign_structure','Demo search','Verify copy','Start paused','medium',?,?,?)`)
        .run(searchId,ws[1].id,search,createHash('sha256').update(search).digest('hex').slice(0,16),new Date().toISOString());
      await page.goto(origin+'/#/approvals/proposed/google/'+searchId);
      await page.reload();
      const searchCard=page.locator('.dcard.proposed').filter({hasText:'Demo search'});
      await searchCard.locator('.decision-scope summary').click();
      for(const field of ['45 EUR',locale==='fa-IR'?'متوقف':'PAUSED','assembly','jobs','Get a quote','https://demo.example/service'])assert.ok((await searchCard.innerText()).includes(field));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      fixture.prepare("DELETE FROM actions WHERE id=? AND status='proposed'").run(searchId);
      const copyId='copy_'+width;
      const copy=JSON.stringify({execution:'api',draft_only:true,steps:[{tool:'ads_create_ad',order:1,params:{ad_account_id:'12345'},
        adCopy:{source:'101',copy:{name:'Demo ad',feed:{bodies:[{text:'Primary one'},{text:'Primary two'}],titles:[{text:'Demo headline'}],descriptions:[{text:'Demo description'}]}}}}]});
      fixture.prepare(`INSERT INTO actions(id,workspace_id,agent_id,department,platform,type,title,why,outcome,risk,payload,hash,created_at)
        VALUES(?,?,'meta-builder','meta','meta','duplicate_structure','Demo copy','Verify copy','Draft only','medium',?,?,?)`)
        .run(copyId,ws[1].id,copy,createHash('sha256').update(copy).digest('hex').slice(0,16),new Date().toISOString());
      await page.goto(origin+'/#/desk/business/'+ws[1].id);
      await page.locator('.dh-starters').waitFor();
      await composer.fill(locale === 'fa-IR' ? 'سلام' : 'Hello');
      await composer.press('Enter');
      await page.locator('.dh-turn.them').first().waitFor();
      assert.equal(await page.locator('.dcard').count(),0);
      await checkStatus(locale === 'fa-IR' ? 'وضعیت' : 'Status','Demo copy');
      const details=page.locator('.dcard.proposed details.decision-scope').filter({hasText:'Demo ad'});
      await details.locator('summary').click();
      for(const value of ['Primary one','Primary two','Demo headline','Demo description']) await details.getByText(value,{exact:true}).waitFor();
      const reject=page.waitForResponse(r=>r.url().endsWith('/'+copyId+'/decide'));
      await page.locator('.dh-turn .dcard.proposed').filter({hasText:'Demo ad'}).getByRole('button',{name:/^Reject$|^رد$/}).click();
      assert.equal((await reject).status(),200);
      await details.waitFor({state:'detached'});
      assert.equal(fixture.prepare("SELECT status FROM actions WHERE id=?").get(copyId).status,'rejected');
      await page.reload();
      await page.locator('.dh-turn.them').nth(1).waitFor();
      assert.equal(await page.locator('.dcard.proposed').count(),0);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    } finally { fixture.close(); }
    // Exercise the journal against the isolated test server and database only.
    const demo=new DatabaseSync(join(dir,'data','agency.db'));
    try{
      const business=ws[1].id, report='rep_demo'+locale.slice(0,2), account='1234567890';
      const original=demo.prepare('SELECT settings FROM workspaces WHERE id=?').get(business).settings;
      const update=demo.prepare('UPDATE workspaces SET settings=? WHERE id=?');
      update.run(JSON.stringify({...JSON.parse(original),google_ads_customer_id:account}),business);
      const at=new Date().toISOString(),day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
      const row={id:'99',campaign:'99',campaignName:'Quote',name:'Quote',state:'ENABLED',currency:'USD',goal:'leads',event:'Lead',
        spend:80,results:4,leads:4,clicks:20,impressions:2000,value:null,purchases:null,messages:null};
      const snapshot={binding:createHash('sha256').update(JSON.stringify([business,'google_ads',account])).digest('hex'),
        platform:'google_ads',account:'…7890',days:7,at,period:day(-7)+' – '+day(-1)+' · UTC',priorPeriod:day(-14)+' – '+day(-8),
        campaigns:[row],sets:[],priorSets:[],ads:[{...row,id:'95'}],previous:[{...row,spend:85}],partial:false,spendPaused:0,adCount:1,campaignCount:1};
      const step={task:'Check tracking',measure:'One event per lead',owner:'Analyst',review:day(7)};
      demo.prepare("INSERT INTO reports(id,workspace_id,agent_id,department,title,brief,markdown,created_at) VALUES (?,?,'report-analyst','exec','Audit',?,'Demo [source](https://example.com) ![pixel](https://example.com/p?d=1)<img src=https://example.com/q>',?)")
        .run(report,business,locale==='en-US'?'Review results':'بررسی عملکرد',at);
      demo.prepare('INSERT INTO audit_visuals(report_id,workspace_id,snapshots,steps,rebuilt) VALUES(?,?,?,?,0)')
        .run(report,business,JSON.stringify([snapshot]),JSON.stringify([step]));
      await page.route('**/api/ws/*/paid/*/report',route=>route.fulfill({json:{platform:'google_ads',available:false,read:null,cached:true}}));
      await page.goto(origin+'/#/reports/live/'+business+'/'+report);
      await page.locator('dialog .av-fallback').waitFor();
      assert.equal(await page.locator('.av-tiles>div').count(),4);
      // Agent text keeps its links, and an image in it never loads.
      assert.equal(await page.locator('.av-detail .md a').count(),1);
      assert.equal(await page.locator('.av-detail .md img').count(),0);
      assert.equal(await page.locator('.av-detail[open]').count(),0);
      await page.locator('.av-lead button').click();
      await page.locator('.av-step .av-text').click();
      const form=page.locator('.av-form'),save=form.locator('button').first();
      await form.locator('input:not([type=checkbox])').fill('Adjusted daily budget '+locale);
      assert.ok(await save.isDisabled());
      await form.locator('input[type=checkbox]').check();
      const logged=page.waitForResponse(r=>r.url()===origin+'/api/ws/'+business+'/audits/'+report+'/change');
      await save.click();
      assert.equal((await logged).status(),200);
      const log=demo.prepare('SELECT id FROM audit_changes WHERE report_id=?').get(report);
      assert.ok(log?.id);
      await page.locator('.av-history details').first().waitFor();
      demo.prepare('INSERT INTO audit_measurements VALUES (?,?,?,?,?)').run(log.id,day(1)+' – '+day(7)+' · UTC',at,18,1);
      await page.reload();
      const entry=page.locator('.av-history details').filter({hasText:'Adjusted daily budget '+locale});
      await entry.locator('summary').click();
      await entry.locator('.av-trend').waitFor();
      assert.equal(await entry.locator('.av-trend i').count(),2);
      assert.ok(await page.locator('dialog .drawer-body').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      update.run(original,business);
      // The next locale must see only the original report fixtures in the library.
      demo.prepare('DELETE FROM audit_measurements WHERE change_id=?').run(log.id);
      demo.prepare('DELETE FROM audit_changes WHERE report_id=?').run(report);
      demo.prepare('DELETE FROM audit_visuals WHERE report_id=?').run(report);
      demo.prepare('DELETE FROM reports WHERE id=?').run(report);
      console.log(locale,'isolated visual audit, change log, reload and follow-up chart passed');
    }finally{demo.close();}
    console.log(locale, 'checked', paths.length, 'routes, scoped chat, monitoring, edited approvals and separate execution');
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  if (panel.exitCode === null) {
    const closed = once(panel, 'exit');
    panel.kill();
    await closed;
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
