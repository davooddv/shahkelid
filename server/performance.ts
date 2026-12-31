// Pure reporting math shared by the Director and the dashboard. No server imports here.
export const channels=['meta','google_ads','organic','offline','other'] as const;
export type Channel=typeof channels[number];
export type Row={day:string;channel:Channel;spend?:number;impressions?:number;clicks?:number;results?:number;leads?:number;sales?:number;revenue?:number;currency?:string};
export type Detail={stage:'new'|'quoted'|'negotiation'|'won'|'lost';value:number;won_on:string;postcode:string};
export type Sources={daily:Row[];cohorts:(Row & {details?:Detail[]})[]};
export const shift=(day:string,n:number)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
export const span=(start:string,end:string)=>Math.round((Date.parse(end)-Date.parse(start))/86400000)+1;
const paid=(c:Channel)=>c==='meta'||c==='google_ads';
const ratio=(a:number|null,b:number|null)=>a!=null&&b!=null&&b>0?a/b:null;
const total=(rows:Row[],key:'spend'|'results'|'leads'|'sales'|'revenue'|'clicks'|'impressions')=>
  rows.length && rows.every(r=>Number.isFinite(r[key]))?rows.reduce((v,r)=>v+r[key]!,0):null;

export function summarize(source:Sources,start:string,end:string,channel:Channel|'all',currency:string) {
  const match=(r:Row)=>r.day>=start&&r.day<=end&&(channel==='all'||r.channel===channel);
  const daily=source.daily.filter(match), crm=source.cohorts.filter(match);
  const ads=daily.filter(r=>paid(r.channel)), paidCrm=crm.filter(r=>paid(r.channel));
  const spend=total(ads,'spend'),results=total(ads,'results');
  const clicks=total(ads,'clicks'),impressions=total(ads,'impressions');
  const leads=total(crm,'leads'),sales=total(crm,'sales');
  const valid=crm.every(r=>r.currency===currency);
  const revenue=valid?total(crm,'revenue'):null;
  const keys=(rows:Row[])=>new Set(rows.map(r=>r.channel+r.day));
  const accounts=keys(ads);
  const aligned=ads.length>0&&ads.length===paidCrm.length&&paidCrm.every(r=>accounts.has(r.channel+r.day));
  const metrics={spend,results,platformCost:ratio(spend,results),leads,sales,revenue,
    roas:aligned&&valid?ratio(total(paidCrm,'revenue'),spend):null,
    cpl:aligned?ratio(spend,total(paidCrm,'leads')):null,close:ratio(sales,leads),average:ratio(revenue,sales),
    impressions,clicks,ctr:ratio(clicks,impressions),cpc:ratio(spend,clicks),
    organic:total(daily.filter(r=>r.channel==='organic'),'clicks')};
  const days=span(start,end);
  const coverage=(rows:Row[])=>channels.filter(c=>rows.some(r=>r.channel===c)).map(c=>c+'='+rows.filter(r=>r.channel===c).length).join(',');
  const adCoverage=coverage(ads),crmCoverage=coverage(crm),searchCoverage=coverage(daily.filter(r=>r.channel==='organic'));
  const complete=(rows:Row[])=>!!rows.length&&rows.length===new Set(rows.map(r=>r.channel)).size*days;
  const fullAds=complete(ads), fullCRM=complete(crm),fullPaid=aligned&&fullAds;
  const coverageFor=(metric:keyof typeof metrics)=>{
    if (metric==='organic') return total(daily.filter(r=>r.channel==='organic'),'clicks')!==null && searchCoverage==='organic='+days ? 'organic' : '';
    if (['spend','results','platformCost','impressions','clicks','ctr','cpc'].includes(metric)) return fullAds?adCoverage:'';
    if (metric==='cpl'||metric==='roas') return fullPaid?adCoverage:'';
    return fullCRM?crmCoverage:'';
  };
  return {metrics,coverageFor,aligned,valid,has:daily.length+crm.length>0,days,partial:
    (ads.length>0&&!fullAds)||(crm.length>0&&!fullCRM)||(searchCoverage!==''&&searchCoverage!=='organic='+days),
    adDays:new Set(ads.map(r=>r.day)).size, crmDays:new Set(crm.map(r=>r.day)).size};
}
export type Metric=keyof ReturnType<typeof summarize>['metrics'];

export function parseCohorts(text:string) {
  const lines=text.replace(/^\uFEFF/,'').trim().split(/\r?\n/);
  if(lines.shift()?.trim().toLowerCase()!=='date,channel,leads,sales,revenue'||!lines.length) throw Error('header');
  return lines.map(line=>{
    const values=line.split(',').map(s=>s.trim());
    if(values.length!==5||!values.slice(2).every(v=>/^\d+(\.\d+)?$/.test(v)))throw Error('columns');
    const [day,channel,leads,sales,revenue]=values;
    if(!channels.includes(channel as Channel)||!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isInteger(+leads)||!Number.isInteger(+sales)||+sales>+leads) throw Error('invalid');
    return {day,channel,leads:+leads,sales:+sales,revenue:+revenue};
  });
}

// Optional anonymous detail import, grouped by the same day and channel as totals.
export function parseLeadDetails(text:string) {
  const lines=text.replace(/^\uFEFF/,'').trim().split(/\r?\n/);
  if(lines.shift()?.trim().toLowerCase()!=='date,channel,stage,value,won_on,postcode'||!lines.length||lines.length>20000) throw Error('header');
  const groups=new Map<string,{day:string;channel:string;leads:number;sales:number;revenue:number;details:Detail[]}>();
  for(const line of lines){
    const fields=line.split(',').map(s=>s.trim());
    const [day,channel,stage,amount,won_on,postcode]=fields;
    if(fields.length!==6||!channels.includes(channel as Channel)||!['new','quoted','negotiation','won','lost'].includes(stage)||
       !/^\d+(\.\d{1,2})?$/.test(amount)||!/^\d{4}-\d\d-\d\d$/.test(day)||
       (stage==='won'?(!/^\d{4}-\d\d-\d\d$/.test(won_on)||won_on<day):!!won_on)||
       (postcode&&!/^[a-z0-9 -]{2,10}$/i.test(postcode))) throw Error('Invalid anonymous lead.');
    const key=channel+day;
    if(!groups.has(key))groups.set(key,{day,channel,leads:0,sales:0,revenue:0,details:[]});
    const row=groups.get(key)!;
    row.details.push({stage:stage as Detail['stage'],value:Number(amount),won_on,postcode:postcode.toUpperCase()});
    row.leads++;
    if(stage==='won'){row.sales++;row.revenue=Math.round((row.revenue+Number(amount))*100)/100;}
  }
  return [...groups.values()];
}

// Qualification is defined by the business. Only assess cohorts with complete detail.
export function qualityStats(source:Sources,start:string,end:string,channel:Channel|'all',stages:string[]){
  const rows=source.cohorts.filter(r=>r.day>=start&&r.day<=end&&(channel==='all'||r.channel===channel));
  const leads=rows.flatMap(r=>r.details??[]);
  const complete=rows.length>0&&rows.every(r=>r.leads===(r.details?.length??0));
  const qualified=complete&&stages.length?leads.filter(d=>stages.includes(d.stage)).length:null;
  const delays=rows.flatMap(r=>(r.details??[]).filter(d=>d.stage==='won').map(d=>span(r.day,d.won_on)-1)).sort((a,b)=>a-b);
  const mid=Math.floor(delays.length/2);
  return {qualified, rate:ratio(qualified,leads.length), median:complete&&delays.length?
    (delays[mid]+delays[Math.floor((delays.length-1)/2)])/2:null};
}

// ── campaigns over any period, and the few things worth saying about it
export type CampaignDay={day:string;channel:Channel;id:string;name:string;state:string;goal:string;event:string;currency:string|null;
  spend:number|null;impressions:number|null;clicks:number|null;results:number|null;value:number|null};
export type CampaignTotal={id:string;name:string;channel:Channel;state:string;goal:string;event:string;currency:string|null;
  spend:number;impressions:number;clicks:number;results:number|null;value:number|null;days:number;ctr:number|null;cpc:number|null;cpr:number|null};
export const outcomeGoal=(goal:string)=>!['awareness','traffic'].includes(goal);
/** Platforms omit the result on a day without one. A campaign that never reports a result in the period stays unknown. */
export function campaignTotals(rows:CampaignDay[],start:string,end:string,channel:Channel|'all'='all'):CampaignTotal[]{
  const found=new Map<string,CampaignDay[]>();
  for(const r of rows)if(r.day>=start&&r.day<=end&&(channel==='all'||r.channel===channel))
    found.set(r.channel+r.id,[...found.get(r.channel+r.id)??[],r]);
  return [...found.values()].map(list=>{
    list.sort((a,b)=>a.day.localeCompare(b.day));
    const latest=list.at(-1)!,named=[...list].reverse().find(r=>r.event&&r.results!=null)??latest;
    const same=list.every(r=>r.results==null||r.event===named.event);
    const add=(key:'spend'|'impressions'|'clicks'|'results'|'value')=>list.reduce((n,r)=>n+(r[key]??0),0);
    const spend=add('spend'),impressions=add('impressions'),clicks=add('clicks');
    const results=same&&list.some(r=>r.results!=null)?add('results'):null;
    return {id:latest.id,name:latest.name,channel:latest.channel,state:latest.state,goal:named.goal,event:named.event,currency:latest.currency,
      spend,impressions,clicks,results,value:list.some(r=>r.value!=null)?add('value'):null,days:list.length,
      ctr:ratio(clicks,impressions),cpc:ratio(spend,clicks),cpr:outcomeGoal(named.goal)?ratio(spend,results):null};
  }).filter(c=>c.spend||c.impressions||c.results).sort((a,b)=>b.spend-a.spend);
}

/** What a reader narrowed the report to. Campaign keys are channel+id. */
export type CampaignFilter={campaigns:string[];state:'all'|'on'|'off';goal:string};
export const running=(state:string)=>/^(?:ACTIVE|ENABLED)$/.test(state);
/** Status is the campaign's latest one, so a campaign paused yesterday keeps its earlier days under "paused". */
export function filterCampaigns(rows:CampaignDay[],f:CampaignFilter):CampaignDay[]{
  if(!f.campaigns.length&&f.state==='all'&&f.goal==='all')return rows;
  const latest=new Map<string,CampaignDay>();
  for(const r of rows){const k=r.channel+r.id;if(!latest.has(k)||latest.get(k)!.day<=r.day)latest.set(k,r);}
  const keep=new Set([...latest].filter(([k,r])=>(!f.campaigns.length||f.campaigns.includes(k))&&(f.state==='all'||running(r.state)===(f.state==='on'))&&(f.goal==='all'||r.goal===f.goal)).map(([k])=>k));
  return rows.filter(r=>keep.has(r.channel+r.id));
}
/**
 * Daily channel rows made from chosen campaigns, by the same rules as the collected totals: reach and clicks are not results, and a
 * campaign that reports results elsewhere counts zero on a day without one. `all` tells how far each platform was read.
 */
export function campaignRows(rows:CampaignDay[],all:CampaignDay[]=rows):Row[]{
  return [...new Set(rows.map(r=>r.channel))].flatMap(channel=>{
    const mine=rows.filter(r=>r.channel===channel),counted=new Set(mine.filter(r=>outcomeGoal(r.goal)&&r.results!=null).map(r=>r.id));
    const byDay=new Map<string,CampaignDay[]>();
    for(const r of mine){const list=byDay.get(r.day);if(list)list.push(r);else byDay.set(r.day,[r]);}
    let first='9999',last='';
    for(const r of all)if(r.channel===channel){if(r.day<first)first=r.day;if(r.day>last)last=r.day;}
    const add=(list:CampaignDay[],k:'spend'|'impressions'|'clicks'|'results')=>list.reduce((n,r)=>n+(r[k]??0),0);
    return Array.from({length:span(first,last)},(_,i)=>{
      const day=shift(first,i),list=byDay.get(day)??[];
      return {day,channel,spend:add(list,'spend'),impressions:add(list,'impressions'),clicks:add(list,'clicks'),
        ...(counted.size?{results:add(list.filter(r=>counted.has(r.id)&&outcomeGoal(r.goal)),'results')}:{})};
    });
  });
}

/** Days Search Console trails the rest of the report, up to four. Beyond that it is out of date, not late. */
export function organicLag(source:Sources,end:string):number{
  const last=source.daily.filter(r=>r.channel==='organic'&&r.day<=end).map(r=>r.day).sort().at(-1);
  const days=last?span(last,end)-1:0;
  return days<=4?days:0;
}

export type Tone='good'|'bad'|'warn'|'neutral';
export type Insight={id:string;tone:Tone;channel?:Channel;name?:string;other?:string;otherChannel?:Channel;now?:number;before?:number;change?:number;
  count?:number;share?:number;metric?:Metric;target?:number};
const moved=(a:number|null,b:number|null)=>a!=null&&b!=null&&b>0?(a-b)/b:null;
/**
 * The report's headline findings, worked out from saved figures only. Each one compares like with like and needs enough results
 * to mean something, so a quiet or incomplete period says less rather than guessing.
 */
export function insights(source:Sources,campaigns:CampaignDay[],o:{start:string;end:string;prevStart?:string;prevEnd?:string;channel?:Channel|'all';currency:string;
  goal?:{metric:Metric;target:number|null;days:number}}):Insight[]{
  const channel=o.channel??'all',found:Insight[]=[];
  const now=summarize(source,o.start,o.end,channel,o.currency),m=now.metrics;
  const past=o.prevStart&&o.prevEnd?summarize(source,o.prevStart,o.prevEnd,channel,o.currency):null;
  const versus=(k:Metric)=>past&&now.coverageFor(k)&&now.coverageFor(k)===past.coverageFor(k)?moved(m[k],past.metrics[k]):null;
  if(o.goal?.target&&o.goal.days===now.days&&channel==='all'&&m[o.goal.metric]!=null&&now.coverageFor(o.goal.metric)){
    const value=m[o.goal.metric]!,met=o.goal.metric==='cpl'?value<=o.goal.target:value>=o.goal.target;
    found.push({id:'goal',tone:met?'good':'bad',metric:o.goal.metric,now:value,target:o.goal.target});
  }
  // Cost per lead from the CRM is the better measure where it exists; otherwise the platform's own result.
  const cost:Metric=m.cpl!=null?'cpl':'platformCost',volume:Metric=cost==='cpl'?'leads':'results';
  const change=versus(cost);
  if(change!=null&&Math.abs(change)>=.1&&(m[volume]??0)>=10&&(past!.metrics[volume]??0)>=10)
    found.push({id:'cost',tone:change<0?'good':'bad',metric:cost,now:m[cost]!,before:past!.metrics[cost]!,change,count:m[volume]!});
  const sold=versus('revenue');
  if(sold!=null&&Math.abs(sold)>=.1&&(m.sales??0)>=5)found.push({id:'revenue',tone:sold>0?'good':'bad',now:m.revenue!,before:past!.metrics.revenue!,change:sold,count:m.sales!});
  if(channel==='all'){
    const sides=(['meta','google_ads'] as const).map(c=>({c,s:summarize(source,o.start,o.end,c,o.currency).metrics})).filter(x=>x.s[cost]!=null&&(x.s[volume]??0)>=10);
    if(sides.length===2){
      const [low,high]=sides.sort((a,b)=>a.s[cost]!-b.s[cost]!);
      const gap=high.s[cost]!/low.s[cost]!-1;
      if(gap>=.2)found.push({id:'platform',tone:'neutral',channel:low.c,otherChannel:high.c,metric:cost,now:low.s[cost]!,before:high.s[cost]!,change:gap});
    }
  }
  const list=campaignTotals(campaigns,o.start,o.end,channel).filter(c=>outcomeGoal(c.goal));
  for(const c of ['meta','google_ads'] as const){
    const mine=list.filter(x=>x.channel===c&&x.spend>0),known=mine.filter(x=>x.results!=null);
    if(!mine.length)continue;
    const spend=mine.reduce((n,x)=>n+x.spend,0);
    // Only campaigns counting the same event can be ranked against each other.
    const events=new Set(known.map(x=>x.event));
    const counted=known.reduce((n,x)=>n+x.results!,0),average=events.size===1&&counted>=10?known.reduce((n,x)=>n+x.spend,0)/counted:null;
    if(average){
      const waste=known.filter(x=>x.results===0&&x.spend>=2*average).sort((a,b)=>b.spend-a.spend);
      if(waste.length)found.push({id:'waste',tone:'bad',channel:c,name:waste[0].name,now:waste.reduce((n,x)=>n+x.spend,0),count:waste.length,before:average});
      const best=known.filter(x=>x.results!>=10&&x.cpr!<=.75*average).sort((a,b)=>a.cpr!-b.cpr!)[0];
      if(best&&known.length>1)found.push({id:'best',tone:'good',channel:c,name:best.name,now:best.cpr!,before:average,change:best.cpr!/average-1,count:best.results!});
    }
    if(mine.length>=3&&mine[0].spend/spend>=.6)found.push({id:'focus',tone:'warn',channel:c,name:mine[0].name,share:mine[0].spend/spend});
  }
  // Search Console publishes two or three days late, so its two windows end on its own last day.
  const lag=organicLag(source,o.end);
  const search=(from:string,to:string)=>{const s=summarize(source,shift(from,-lag),shift(to,-lag),'organic',o.currency);return s.coverageFor('organic')?s.metrics.organic:null;};
  const clicks=channel==='all'||channel==='organic'?search(o.start,o.end):null;
  const before=clicks!=null&&o.prevStart&&o.prevEnd?search(o.prevStart,o.prevEnd):null,organic=moved(clicks,before);
  if(organic!=null&&Math.abs(organic)>=.15&&clicks!>=50)found.push({id:'organic',tone:organic>0?'good':'bad',now:clicks!,before:before!,change:organic});
  const weight:Record<string,number>={goal:0,waste:1,cost:2,revenue:3,best:4,platform:5,organic:6,focus:7};
  return found.sort((a,b)=>weight[a.id]-weight[b.id]).slice(0,6);
}

const channelNames:Record<Channel,[string,string]>={meta:['Meta','متا'],google_ads:['Google Ads','گوگل'],organic:['organic search','جست‌وجوی ارگانیک'],offline:['walk-ins','مراجعهٔ حضوری'],other:['other','سایر']};
/** One plain sentence per finding, used word for word by the page, the Director and the Reporting agent. */
export function insightText(i:Insight,fa:boolean,money:(n:number)=>string,label:(k:Metric)=>string):string{
  const number=(n:number)=>n.toLocaleString(fa?'fa-IR':'en-US',{maximumFractionDigits:1});
  const pct=(n:number)=>Math.abs(n).toLocaleString(fa?'fa-IR':'en-US',{style:'percent',maximumFractionDigits:0});
  const value=(k:Metric,n:number)=>['spend','revenue','cpl','average','platformCost','cpc'].includes(k)?money(n):k==='roas'?number(n)+'×':k==='close'||k==='ctr'?pct(n):number(n);
  const where=(c?:Channel)=>c?channelNames[c][fa?1:0]:'';
  const up=(i.change??0)>0;
  switch(i.id){
    case 'goal': return fa?`هدف دوره ${i.tone==='good'?'محقق شد':'محقق نشد'}. ${label(i.metric!)}: ${value(i.metric!,i.now!)} در برابر هدف ${value(i.metric!,i.target!)}.`
      :`Target ${i.tone==='good'?'met':'missed'}. ${label(i.metric!)}: ${value(i.metric!,i.now!)} against ${value(i.metric!,i.target!)} planned.`;
    case 'cost': return fa?`${label(i.metric!)} ${pct(i.change!)} ${up?'گران‌تر':'ارزان‌تر'} شد: از ${money(i.before!)} به ${money(i.now!)}، با ${number(i.count!)} نتیجه.`
      :`${label(i.metric!)} ${up?'rose':'fell'} ${pct(i.change!)}, from ${money(i.before!)} to ${money(i.now!)}, on ${number(i.count!)} results.`;
    case 'revenue': return fa?`درآمد ${pct(i.change!)} ${up?'بیشتر':'کمتر'} شد: از ${money(i.before!)} به ${money(i.now!)}، از ${number(i.count!)} فروش.`
      :`Revenue ${up?'grew':'fell'} ${pct(i.change!)}, from ${money(i.before!)} to ${money(i.now!)}, from ${number(i.count!)} sales.`;
    case 'platform': return fa?`${where(i.channel)} ارزان‌تر نتیجه می‌دهد: ${money(i.now!)} در برابر ${money(i.before!)} در ${where(i.otherChannel)}. پیش از جابه‌جایی بودجه کیفیت لیدها را مقایسه کن.`
      :`${where(i.channel)} delivers at a lower cost: ${money(i.now!)} against ${money(i.before!)} on ${where(i.otherChannel)}. Compare lead quality before moving budget.`;
    case 'waste': return fa?(i.count===1?`«${i.name}» در ${where(i.channel)} ${money(i.now!)} هزینه کرده و هیچ نتیجه‌ای ثبت نکرده است.`:`${number(i.count!)} کمپین در ${where(i.channel)} روی هم ${money(i.now!)} هزینه کرده‌اند و هیچ نتیجه‌ای ثبت نکرده‌اند. بزرگ‌ترین: «${i.name}».`)
      :i.count===1?`“${i.name}” on ${where(i.channel)} spent ${money(i.now!)} with no recorded result.`:`${number(i.count!)} campaigns on ${where(i.channel)} spent ${money(i.now!)} with no recorded result. The largest is “${i.name}”.`;
    case 'best': return fa?`بهترین کمپین ${where(i.channel)} «${i.name}» است: هر نتیجه ${money(i.now!)}، یعنی ${pct(i.change!)} کمتر از میانگین حساب.`
      :`“${i.name}” is the most efficient ${where(i.channel)} campaign at ${money(i.now!)} per result, ${pct(i.change!)} below the account average.`;
    case 'focus': return fa?`${pct(i.share!)} از هزینهٔ ${where(i.channel)} در یک کمپین متمرکز است: «${i.name}».`:`${pct(i.share!)} of ${where(i.channel)} spend sits in one campaign, “${i.name}”.`;
    case 'organic': return fa?`کلیک ارگانیک ${pct(i.change!)} ${up?'بیشتر':'کمتر'} شد: از ${number(i.before!)} به ${number(i.now!)}.`:`Organic clicks ${up?'grew':'fell'} ${pct(i.change!)}, from ${number(i.before!)} to ${number(i.now!)}.`;
  }
  return '';
}
