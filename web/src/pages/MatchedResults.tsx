import {pairedEvidence,spendGaps} from '../../../shared/paid-comparison';
import type {AdChannel,PeriodRead} from '../../../shared/ads-audit';

export function MatchedResults({read,platform,fa}:{read:PeriodRead;platform:AdChannel;fa:boolean}){
 return <Comparison campaigns={read.campaigns} fa={fa} groups={pairedEvidence(platform,read)} gaps={spendGaps(read)}/>;
}
export function Comparison({campaigns,groups,gaps,fa}:{campaigns:PeriodRead['campaigns'];groups:ReturnType<typeof pairedEvidence>;gaps:ReturnType<typeof spendGaps>;fa:boolean}){
 const names=new Map(campaigns.map(c=>[c.id,c.name]));
 const t=(en:string,faText:string)=>fa?faText:en;
 const num=(n:number|null)=>n==null?'—':n.toLocaleString('en-US',{maximumFractionDigits:2});
 const pct=(n:number|null)=>n==null?'—':num(n*100)+'%';
 if(!groups.length&&!gaps.length)return null;
 return <section className="rp-box la-matched">
   <h2>{t('Like-for-like results','مقایسهٔ کمپین‌های مشترک')}</h2>
   {!!groups.length&&<small>{t('Previous → current. Only campaigns with matching metrics in both periods. Platform results may still change.','از دورهٔ قبل به دورهٔ فعلی، فقط کمپین‌های دارای داده و معیار یکسان. نتایج پلتفرم هنوز ممکن است تغییر کنند.')}</small>}
   {groups.slice(0,8).map((g,index)=>{
     const x=g.largestLoss,a=g.before,b=g.after;
     return <article key={index}>
       <strong><bdi>{g.event}</bdi> · {g.matched} {t('campaigns','کمپین')} · {g.currency}</strong>
       <div>{t('Spend','هزینه')} <bdi>{num(a.spend)} → {num(b.spend)}</bdi> · {t('Results','نتیجه')} <bdi>{num(a.results)} → {num(b.results)}</bdi> · CPA <bdi>{num(a.cpa)} → {num(b.cpa)} ({pct(g.cpaChange)})</bdi></div>
       {a.observedCategories&&b.observedCategories&&<div>{t('Measured conversions','تبدیل‌های ثبت‌شده')} {Array.from(new Set([...Object.keys(a.observedCategories),...Object.keys(b.observedCategories)])).map(k=><bdi key={k}> · {k} {num(a.observedCategories?.[k]??0)} → {num(b.observedCategories?.[k]??0)}</bdi>)}</div>}
       {x&&<div>{t('Largest loss','بیشترین افت')} · <bdi>{names.get(x.id)??x.id} ({num(x.delta)})</bdi> {x.shareOfNetLoss!=null&&<> · <bdi>{pct(x.shareOfNetLoss)}</bdi> {t('of net decline','از افت خالص')}</>}</div>}
       {x?.clickContribution!=null&&<small>{t('Arithmetic split of this change','تفکیک عددی این تغییر')} · {t('Click volume','تعداد کلیک')} <bdi>{num(x.clickContribution)}</bdi> · {t('Results per click','نتیجه به ازای کلیک')} <bdi>{num(x.rateContribution)} ({pct(x.priorRate)} → {pct(x.rate)})</bdi></small>}
       <small>{g.ids.map(id=>names.get(id)??id).join(' · ')}{g.matched>g.ids.length?' …':''}</small>
     </article>;
   })}
   {!!gaps.length&&<div className="la-warning">{t('Campaign spend minus reported ad spend. Use campaign totals.','اختلاف هزینهٔ کمپین با جمع آگهی‌های گزارش‌شده. جمع کمپین را مبنا قرار دهید.')}
      {gaps.slice(0,5).map(g=><p key={g.id}><bdi>{names.get(g.id)??g.id} · {g.currency} {num(g.campaignSpend)} − {num(g.adSpend)} = {num(g.gap)}</bdi></p>)}
   </div>}
 </section>;
}
