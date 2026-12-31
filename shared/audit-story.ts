import type {AdChannel,Delivery,Stat} from './ads-audit.ts';

export type NextStep={task:string;measure:string;owner:string;review:string};
export type Snapshot={
  matched?:ReturnType<typeof import('./paid-comparison.ts').pairedEvidence>;
  gaps?:ReturnType<typeof import('./paid-comparison.ts').spendGaps>;
  platform:AdChannel;at:string;period:string;priorPeriod?:string;days:number;account:string|null;
  campaigns:Delivery[];previous:Delivery[]|null;sets:Delivery[];priorSets:Delivery[];ads:Delivery[];
  spendPaused:number|null;partial:boolean;campaignCount:number;adCount:number;
};
export type MeasurePoint={at:string;period:string;value:number;overlap:boolean};
export type TrackedChange={
  id:string;title:string;entity:string;entityId:string;campaign:string;goal:string;event:string;attribution?:string;platform:AdChannel;metric:Stat;currency:string|null;before:number;period:string;
  changed:string;due:string;points:MeasurePoint[];report:string;step:number;automatic:boolean;
};
export type ActionCheck={id:string;title:string;platform:string;changed:string;due:string;metric:string;before:string;after?:string;verdict?:string;range?:string};
export type AuditStory={panels:Snapshot[];steps:NextStep[];changes:TrackedChange[];actions:ActionCheck[];rebuilt:boolean};
