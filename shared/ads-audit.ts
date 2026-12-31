export type AdChannel='meta'|'google_ads';
export type WindowDays=1|7|30|90;
export type Objective='leads'|'sales'|'messages'|'traffic'|'awareness'|'results';
export type Counts={spend:number|null;impressions:number|null;clicks:number|null;results:number|null;value:number|null;messages:number|null;leads:number|null;purchases:number|null};
export type Delivery=Counts & {
 id:string;name:string;state:string;currency:string|null;goal:Objective;event:string;goalSource?:'business'|'campaign'|'event';
 conversionMix?:Record<string,number>;
 campaign:string;campaignName:string;group?:string;groupId?:string;attribution?:string;optimization?:string;reach?:number|null;landingViews?:number|null;creative?:string;preview?:string;copy?:string;frequency?:number|null;
};
export type PeriodRead={at:string;via:string;period:string;campaigns:Delivery[];ads:Delivery[];previous:Delivery[]|null;priorPeriod?:string;adsIncomplete:boolean;sets?:Delivery[];previousSets?:Delivery[]|null;setsIncomplete?:boolean;accountMismatch?:boolean};
export type ReportChannel={platform:AdChannel;account:string|null;available:boolean;error?:string;cached:boolean;read:PeriodRead|null};
export type AuditResult={id:string;status:string;report?:string;brief?:string;at:string;children:{pipeline_id:string;status:string}[]};

export function objective(...hints:unknown[]):Objective{
  for(const hint of hints){
    if(typeof hint!=='string')continue;
    const s=hint.toLowerCase();
    if(/purchase|sales|shop|revenue|roas|خرید|فروش|درآمد/.test(s))return 'sales';
    if(/messag|whatsapp|conversation|پیام|واتساپ/.test(s))return 'messages';
    if(/lead|sign.?up|registration|book|appointment|contact|quote|quotation|enquir|inquir|cpl|لید|سرنخ|رزرو/.test(s))return 'leads';
    if(/traffic|link.?click|landing.?page|(?<!(?:store|showroom|clinic|office).?)visit|کلیک|ترافیک/.test(s))return 'traffic';
    if(/awareness|impressions|reach|آگاهی|نمایش/.test(s))return 'awareness';
  }
  return 'results';
}
/** What a Google campaign's conversions are, from their Google categories. Conversions are never clicks or reach. */
export function conversionGoal(categories:Iterable<string>):Objective{
  const goals=new Set([...categories].map(c=>objective(c)));
  const [only]=goals;
  return goals.size===1&&only!=='traffic'&&only!=='awareness'?only:'results';
}
const divide=(a:number|null,b:number|null)=>a!=null&&b!=null&&b>0?a/b:null;
export function rates(row:Counts){
  const cpm=divide(row.spend,row.impressions);
  const reach='event' in row&&row.event==='reach';
  const unique='reach' in row&&typeof row.reach==='number'?row.reach:reach?row.results:null;
  const landingViews='landingViews' in row&&typeof row.landingViews==='number'?row.landingViews:null;
  return {...row,landingViews,landingRate:divide(landingViews,row.clicks),
    costPerThousandReached:row.spend!=null&&unique?1000*row.spend/unique:null,ctr:divide(row.clicks,row.impressions),cpc:divide(row.spend,row.clicks),
    cpm:cpm===null?null:1000*cpm,cpa:reach?null:divide(row.spend,row.results),
    cvr:reach?null:divide(row.results,row.clicks),roas:divide(row.value,row.spend),leadRate:divide(row.leads,row.messages)};
}
export type Stat=keyof ReturnType<typeof rates>;
export function primary(goal:Objective):Stat[]{
  if(goal==='sales')return ['results','cpa','roas','value'];
  if(goal==='traffic')return ['clicks','cpc','ctr','impressions'];
  if(goal==='awareness')return ['results','costPerThousandReached','impressions','cpm'];
  if(goal==='messages')return ['results','cpa','leads','leadRate'];
  return ['results','cpa','cvr','clicks'];
}
// A paused object with no delivery often returns null clicks and a historic, unrelated result type.
export function delivered(r:Delivery){
  return !(r.spend===0&&r.impressions===0&&!r.clicks&&!r.results&&!r.purchases&&!r.leads&&!r.messages&&!r.value);
}
export function activity(rows:Delivery[]){
  const active=rows.filter(delivered);
  return active.length?active:rows;
}
export function totals(input:Delivery[]){
  const rows=activity(input);
  const sum=(k:keyof Counts)=>rows.length&&rows.every(r=>r[k]!==null)?rows.reduce((n,r)=>n+r[k]!,0):null;
  const mixed=new Set(rows.map(r=>r.goal+'|'+r.event+'|'+(r.attribution??''))).size>1;
  const reach=rows[0]?.event==='reach';
  const currency=new Set(rows.map(r=>r.currency));
  const unit=currency.size===1?rows[0].currency:null;
  const metrics=rates({spend:unit?sum('spend'):null,impressions:sum('impressions'),clicks:sum('clicks'),
    results:mixed||reach&&rows.length>1?null:sum('results'),value:unit&&!mixed?sum('value'):null,
    messages:sum('messages'),leads:sum('leads'),purchases:sum('purchases')});
  if(reach){
    metrics.cvr=null;
    metrics.cpa=null;
    metrics.costPerThousandReached=metrics.spend!=null&&metrics.results?1000*metrics.spend/metrics.results:null;
  }
  return {mixed,unit,metrics};
}

export function pausedDelivery(rows:Delivery[]){
  return rows.filter(a=>a.spend!=null&&a.spend>0&&['PAUSED','ADSET_PAUSED','CAMPAIGN_PAUSED'].includes(a.state));
}
export function reconciles(parents:Delivery[],children:Delivery[]){
  const spend=new Map<string,number>();
  for(const row of children){
    if(row.spend==null||!row.campaign&&row.spend>0)return false;
    spend.set(row.campaign,(spend.get(row.campaign)??0)+row.spend);
  }
  for(const c of parents){
    if(c.spend==null||Math.abs(c.spend-(spend.get(c.id)??0))>0.015)return false;
    spend.delete(c.id);
  }
  return ![...spend.values()].some(n=>n>0);
}

/** Ad-level checks use their own denominators and never add to campaign totals. */
export function creativeChecks(read:PeriodRead,days:WindowDays,settings:Record<string,any>){
  return diagnose({...read,campaigns:read.ads,previous:null},days,settings).filter(f=>f.issue!=='missing');
}
export type Issue='blocked'|'missing'|'zero'|'target'|'clicks'|'conversion'|'auction'|'traffic'|'fatigue'|'return'|'delivery'|'cost'|'peer';
export type Finding={id:string;name:string;issue:Issue;stat:Stat;current:number|null;baseline:number|null;spend:number|null;currency:string|null;priority:number};
/** Same-campaign comparison. A signal to investigate differences in lead quality or mix. */
export function setChecks(read:PeriodRead,days:WindowDays,settings:Record<string,any>){
  const sets=read.sets??[];
  const items=diagnose({...read,campaigns:sets,previous:read.previousSets??null},days,settings);
  if(days===1||read.setsIncomplete)return items;
  const eligible=sets.filter(s=>s.state==='ACTIVE'&&s.currency&&s.spend&&s.results&&s.results>=5&&s.event&&s.campaign&&s.goal!=='awareness'&&s.goal!=='traffic');
  const key=(r:Delivery)=>JSON.stringify([r.campaign,r.event,r.attribution,r.currency,r.optimization]);
  const peers=new Map<string,{spend:number;results:number}>();
  for(const s of eligible){
    const group=peers.get(key(s))??{spend:0,results:0};
    group.spend+=s.spend!;group.results+=s.results!;peers.set(key(s),group);
  }
  for(const s of eligible){
    const group=peers.get(key(s))!;
    const others=group.results-s.results!;
    if(others<5)continue;
    const baseline=(group.spend-s.spend!)/others,current=s.spend!/s.results!;
    if(baseline>0&&current>=2*baseline)items.push({id:s.id,name:s.name,issue:'peer',stat:'cpa',current,baseline,spend:s.spend,currency:s.currency,priority:3});
  }
  return items.sort((a,b)=>b.priority-a.priority);
}
export function diagnose(read:PeriodRead,days:WindowDays,settings:Record<string,any>){
  const prior=new Map(read.previous?.map(row=>[row.id,row]));
  const findings:Finding[]=[];
  for(const row of read.campaigns){
    const was=prior.get(row.id);
    const now=rates(row),old=was&&was.currency===row.currency&&was.event===row.event&&was.goal===row.goal&&was.attribution===row.attribution?rates(was):null;
    const add=(issue:Issue,stat:Stat,priority:number,baseline:number|null=old?.[stat]??null)=>{
      findings.push({issue,id:row.id,name:row.name,stat,current:now[stat],baseline,priority,spend:row.spend,currency:row.currency});
    };
    if(/DISAPPROVED|WITH_ISSUES|REJECTED|ERROR/.test(row.state)){add('blocked','impressions',4);continue;}
    if(!['ENABLED','ACTIVE','LEARNING','LIMITED','UNKNOWN'].includes(row.state))continue;
    const outcome=!['awareness','traffic'].includes(row.goal);
    if(!row.currency||row.spend==null||row.impressions==null||row.goal!=='awareness'&&row.clicks==null||outcome&&row.results==null){add('missing','results',3,null);continue;}
    if(days===1)continue;
    if(!row.impressions&&old?.impressions&&old.impressions>=100){add('delivery','impressions',4);continue;}
    if(!row.spend)continue;
    if(!row.clicks&&row.clicks!=null&&row.impressions>=1000&&row.goal!=='awareness')add('clicks','clicks',3);
    const cpl=row.goal==='leads'&&row.currency===settings.currency&&/lead|سرنخ|لید/i.test(row.event)?Number(String(settings.target_cpl??'').trim().replace(/^[$€£]\s*/,'')):0;
    if(outcome&&row.results===0&&((cpl>0&&row.spend>=2*cpl)||(row.clicks??0)>=30))add('zero','results',3);
    if(cpl>0&&now.cpa!=null&&(row.results??0)>=5&&now.cpa>cpl*(1+(Number(settings.alert_cost_pct)||0)/100))add('target','cpa',2,cpl);
    if(!old||!old.spend||!old.impressions||old.impressions<1000||row.impressions<1000)continue;
    if(outcome&&old.cpa&&now.cpa&&old.results!=null&&old.results>=5&&(row.results??0)>=5&&now.cpa>=1.25*old.cpa)add('cost','cpa',2);
    if(old.ctr&&now.ctr!=null&&now.ctr>0&&now.ctr<=old.ctr*.8&&(old.clicks??0)>=30){
      const tired=row.frequency&&was?.frequency&&row.frequency>was.frequency*1.15;
      add(tired?'fatigue':'traffic','ctr',2);
    }
    if(old.cpm&&now.cpm&&now.cpm>=old.cpm*1.25)add('auction','cpm',1);
    if(outcome&&old.cvr&&now.cvr!=null&&now.cvr>0&&now.cvr<=old.cvr*.75&&(old.results??0)>=5&&(row.clicks??0)>=30)
      add('conversion','cvr',2);
    if(row.goal==='sales'&&old.roas&&now.roas!=null&&now.roas<=old.roas*.8&&(old.results??0)>=5)
      add('return','roas',2);
  }
  return findings.sort((a,b)=>b.priority-a.priority||(b.spend??0)-(a.spend??0));
}
