export type EditKind='budget'|'status'|'targeting'|'creative'|'schedule'|'bid'|'created'|'settings';
export type EditLevel='campaign'|'adset'|'ad';
export type MetaEdit={
  key:string; at:string; entity:string; name:string; level:EditLevel; campaign:string; group:string;
  kind:EditKind; label:string; from:string; to:string; origin:'manager'|'other'|'automation'|'panel';
};
export type WindowStats={
  start:string;end:string;currency:string;event:string;attribution:string;spend:number|null;results:number|null;
  impressions:number|null;clicks:number|null;cost:number|null;metric:'cpa'|'cpm'|'cpc';
};
export type EditEffect={
  day:string;entity:string;name:string;level:EditLevel;campaign:string;edits:MetaEdit[];overlap:boolean;limited:boolean;
  before?:WindowStats;early?:[WindowStats,WindowStats];after:WindowStats[];due:string;state:'pending'|'missing'|'changed'|'measured'|'unmapped'|'insufficient';
};
export type MetaHistory={
  since?:string;checked?:string;zone:string;running:boolean;incomplete:boolean;failed:boolean;
  count:number;lag:number|null;skipped:number;effects:EditEffect[];
};
