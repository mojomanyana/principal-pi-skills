// Plain, deterministic inference over reviewed labels. No media parsing, skill installation or execution.
export type Mark={
  atMs:number;action:string;target:string;intent:string;narration?:string;
  scope?:'reusable'|'once'|'uncertain'
};
export type Media={mime:string;bytes:number;sha256:string};
export type Demo={version:1;id:string;goal:string;durationMs:number;markers:Mark[];media?:Media};
export const maxAnnotations=2000,maxDemos=17,maxMedia=256*1024*1024;
const validText=(s:unknown,n:number):s is string=>typeof s==='string'&&!!s.trim()&&s.length<=n&&
  !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(s);
const plain=(o:unknown,keys:string[])=>!!o&&typeof o==='object'&&!Array.isArray(o)&&
  Object.keys(o).every(k=>keys.includes(k));
const normalized=(s:string)=>s.trim().normalize('NFC').replace(/\s+/gu,' ');
const key=(m:Mark)=>JSON.stringify([m.action,normalized(m.target),normalized(m.intent)]);

export function parseDemo(value:unknown):Demo{
  const d=value as Demo;
  if(!plain(d,['version','id','goal','durationMs','markers','media'])||d.version!==1||
    !validText(d.id,64)||!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(d.id)||!validText(d.goal,2000)||
    !Number.isSafeInteger(d.durationMs)||d.durationMs<1||d.durationMs>7_200_000||
    !Array.isArray(d.markers)||d.markers.length<1||d.markers.length>maxAnnotations)
    throw Error('Check the demonstration ID, goal, duration and marker count. A goal may have up to 2,000 characters.');
  if(d.media!==undefined){
    const m=d.media;
    if(!plain(m,['mime','bytes','sha256'])||!validText(m.mime,160)||!/^video\/(?:mp4|webm)(;.*)?$/i.test(m.mime)||
      !Number.isSafeInteger(m.bytes)||m.bytes<=0||m.bytes>maxMedia||!validText(m.sha256,64)||!/^[0-9a-f]{64}$/.test(m.sha256))
      throw Error('Invalid recording reference.');
  }
  let previous=0;
  for(const [i,m] of d.markers.entries()){
    if(!plain(m,['atMs','action','target','intent','narration','scope'])||
      !Number.isSafeInteger(m.atMs)||m.atMs<previous||m.atMs>d.durationMs||
      !validText(m.action,64)||!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(m.action)||
      !validText(m.target,2000)||!validText(m.intent,2000)||
      m.narration!==undefined&&m.narration!==''&&!validText(m.narration,5000)||
      m.scope!==undefined&&!['reusable','once','uncertain'].includes(m.scope))
      throw Error('Check marker '+(i+1)+' in '+d.id+'. Add an action such as open-review, a target and an intent. Target and intent may have up to 2,000 characters, narration up to 5,000.');
    previous=m.atMs;
  }
  return structuredClone(d);
}

type Source={id:string;index:number;atMs:number};
type Moment={source:Source;marker:Mark};
function moments(d:Demo):Moment[]{
  return d.markers.map((marker,i)=>({source:{id:d.id,index:i+1,atMs:marker.atMs},marker}));
}
const ordinary=({marker}:Moment)=>(marker.scope??'reusable')==='reusable';
const brief=({source,marker:m}:Moment)=>({source,action:m.action,target:m.target,intent:m.intent});

// Match in order, retaining individual occurrences of repeated actions. The
// deterministic pairwise intersection is conservative for three or more runs.
// Skipped observations stay visible, including order and intent disagreements.
function align(a:Mark[],b:Moment[]){
  const left=a.map(key),right=b.map(r=>key(r.marker));
  const lengths=Array.from({length:left.length+1},()=>new Uint16Array(right.length+1));
  for(let i=left.length-1;i>=0;i--)for(let j=right.length-1;j>=0;j--){
    lengths[i][j]=left[i]===right[j]?1+lengths[i+1][j+1]:Math.max(lengths[i+1][j],lengths[i][j+1]);
  }
  const pairs:[number,number][]=[];
  let i=0,j=0;
  while(i<left.length&&j<right.length){
    if(left[i]===right[j])pairs.push([i++,j++]);
    else if(lengths[i+1][j]>=lengths[i][j+1])i++;
    else j++;
  }
  return pairs;
}

export function learn(training:unknown[],heldOut:unknown){
  if(training.length<2||training.length>=maxDemos)throw Error('Choose 2 to 16 teaching examples and a separate validation example.');
  const examples=Array.from(training,parseDemo).sort((x,y)=>x.id<y.id?-1:x.id>y.id?1:0);
  const validation=parseDemo(heldOut),all=[...examples,validation];
  if(validation.id.startsWith('caption-'))throw Error('Use a separate manually labelled validation example.');
  const media=all.flatMap(d=>d.media?[d.media.sha256]:[]);
  if(new Set(all.map(d=>d.id)).size!==all.length||new Set(media).size!==media.length)
    throw Error('Use distinct examples and a different recording for validation.');
  const goal=normalized(examples[0].goal);
  if(!all.every(d=>normalized(d.goal)===goal))throw Error('Use the same goal in all examples.');
  const tracks=examples.map(moments);
  let common=tracks[0].filter(ordinary).map(m=>({marker:m.marker,evidence:[m.source]}));
  for(const track of tracks.slice(1)){
    const items=track.filter(ordinary);
    common=align(common.map(c=>c.marker),items).map(([i,j])=>({
      marker:common[i].marker,evidence:[...common[i].evidence,items[j].source]
    }));
  }
  const steps=common.map(({marker,evidence},i)=>({step:i+1,action:marker.action,
    target:normalized(marker.target),intent:normalized(marker.intent),evidence}));
  const included=new Set(steps.flatMap(s=>s.evidence.map(e=>e.id+'/'+e.index)));
  const differences=tracks.flat().filter(({source,marker})=>
    !included.has(source.id+'/'+source.index)&&marker.scope!=='once')
    .map(m=>({...brief(m),reason:m.marker.scope==='uncertain'?'uncertain':'not-common-in-order'}));
  const excluded=all.flatMap(moments).filter(m=>m.marker.scope==='once').map(m=>m.source);
  const observed=moments(validation).filter(m=>m.marker.scope!=='once');
  const reusable=observed.filter(ordinary);
  const matched=align(common.map(c=>c.marker),reusable).map(([i,j])=>({step:i+1,source:reusable[j].source}));
  const missing=steps.filter(s=>!matched.some(p=>s.step===p.step)).map(s=>s.step);
  const extra=observed.filter(m=>!matched.some(p=>p.source.index===m.source.index))
    .map(m=>({...brief(m),reason:m.marker.scope==='uncertain'?'uncertain':'unexpected-in-validation'}));
  const consistent=steps.length>0&&!missing.length&&!extra.length;
  const questions=[];
  if(!steps.length)questions.push('No shared step was established. Check action names, order and intended outcomes.');
  if([...differences,...extra].some(m=>m.reason==='uncertain'))
    questions.push('Review each moment marked Ask before using. Is it reusable, a one-time exception or still unresolved?');
  if(differences.some(m=>m.reason==='not-common-in-order'))
    questions.push('Why do the teaching examples differ in action, intent or order?');
  if(missing.length||extra.some(m=>m.reason==='unexpected-in-validation'))
    questions.push('Does the validation example follow a different path? Check missing and unexpected moments.');
  const comparison={version:1,executable:false,approved:false,goal,training:examples.map(d=>d.id),
    sources:all.map(d=>({id:d.id,durationMs:d.durationMs,...(d.media?{media:d.media}:{})})),
    steps,differences,excluded,validation:{id:validation.id,consistent,matched,missing,extra},questions};
  if(questions.length)return {...comparison,state:'clarify' as const,kind:'workflow-clarification' as const};
  return {...comparison,state:'review' as const,kind:'workflow-draft' as const};
}

// Keep the training comparison stable across validation runs, but never offer
// its common subsequence as a proposed workflow when any question is open.
export function compareExamples(training:unknown[],heldOut:unknown){
  const comparison=learn(training,heldOut);
  if(comparison.state==='review')return comparison;
  const {steps,...evidence}=comparison;
  const missingEvidence=evidence.validation.missing.map(step=>{
    const {action,target,intent,evidence:sources}=steps[step-1];
    return {step,action,target,intent,sources};
  });
  return {...evidence,missingEvidence};
}

// The operator labels a single binary observation. Never infer it from speech,
// the held-out steps, or the absence of an action.
export function compareBranches(question:string,yes:unknown[],no:unknown[]){
  if(!validText(question,2000))throw Error('Enter a yes or no question about the starting situation. A question may have up to 2,000 characters.');
  if(yes.length<3||no.length<3||yes.length+no.length>maxDemos)
    throw Error('Each answer needs at least two teaching examples and one validation example.');
  const all=[...yes,...no].map(parseDemo);
  const media=all.flatMap(d=>d.media?[d.media.sha256]:[]);
  if(new Set(all.map(d=>d.id)).size!==all.length||new Set(media).size!==media.length)
    throw Error('Use distinct examples and recordings across both answers.');
  const goal=normalized(all[0].goal);
  if(!all.every(d=>normalized(d.goal)===goal))throw Error('Use one goal for both answers.');
  const fit=(group:unknown[])=>compareExamples(group.slice(0,-1),group.at(-1));
  const a=fit(yes),b=fit(no);
  const base={version:1,goal,question:normalized(question),unknown:'ask',approved:false,executable:false,
    sources:[...a.sources,...b.sources],excluded:[...a.excluded,...b.excluded]};
  if(a.state==='review'&&b.state==='review'){
    const pattern=(d:typeof a)=>JSON.stringify(d.steps.map(s=>[s.action,s.target,s.intent]));
    if(pattern(a)!==pattern(b))return {...base,state:'review' as const,kind:'conditional-draft' as const,yes:a,no:b};
  }
  const issues=[a,b].flatMap((d,i)=>d.state==='clarify'?[{answer:i?'No':'Yes',report:d}]:[]);
  return {...base,state:'clarify' as const,kind:'conditional-clarification' as const,issues,
    questions:issues.length?issues.flatMap(x=>x.report.questions.map(q=>x.answer+' - '+q)):
      ['Both answers have the same reusable steps. Review a single workflow instead.']};
}

// An optional second decision on either side. Every final outcome needs
// independent examples, even when its first steps agree with another path.
export function treeKeys(follow:unknown){
  if(!plain(follow,['yes','no'])||!Object.keys(follow as object).length)
    throw Error('Choose a follow-up for Yes or No.');
  return ['yes','no'].flatMap(k=>Object.hasOwn(follow as object,k)?[k+'.yes',k+'.no']:[k]);
}
export function compareTree(question:string,followUps:Record<string,string>,routes:Record<string,unknown[]>){
  const keys=treeKeys(followUps);
  if(!validText(question,2000)||Object.values(followUps).some(q=>!validText(q,2000)||normalized(q)===normalized(question)))
    throw Error('Use a different, short question for the follow-up.');
  if(!plain(routes,keys)||keys.some(k=>!Object.hasOwn(routes,k)||!Array.isArray(routes[k])||routes[k].length<3))
    throw Error('Each path needs two teaching runs and a separate validation run.');
  if(keys.reduce((n,k)=>n+routes[k].length,0)>maxDemos)throw Error('Too many examples.');
  const all=keys.flatMap(k=>routes[k].map(parseDemo));
  const media=all.flatMap(d=>d.media?[d.media.sha256]:[]);
  if(new Set(all.map(d=>d.id)).size!==all.length||new Set(media).size!==media.length)
    throw Error('Use distinct examples and recordings across all paths.');
  const goal=normalized(all[0].goal);
  if(!all.every(d=>normalized(d.goal)===goal))throw Error('Use one goal for every path.');
  const leaves=keys.map(key=>({key,report:compareExamples(routes[key].slice(0,-1),routes[key].at(-1))}));
  const base={version:1,goal,question:normalized(question),unknown:'ask',approved:false,executable:false,
    followUps:Object.fromEntries(Object.entries(followUps).map(([k,q])=>[k,normalized(q)])),
    sources:leaves.flatMap(x=>x.report.sources),excluded:leaves.flatMap(x=>x.report.excluded)};
  const issues=leaves.flatMap(({key,report})=>report.state==='clarify'?[{answer:key,report}]:[]);
  const questions=issues.flatMap(i=>i.report.questions.map(q=>i.answer+' - '+q));
  const ready=leaves.flatMap(({key,report})=>report.state==='review'?[{key,report}]:[]);
  const patterns=new Set(ready.map(({report})=>JSON.stringify(report.steps.map(s=>[s.action,s.target,s.intent]))));
  if(patterns.size!==ready.length)questions.push('Some paths have identical steps. Simplify the questions.');
  if(questions.length)return {...base,state:'clarify' as const,kind:'tree-clarification' as const,questions,issues};
  return {...base,state:'review' as const,kind:'tree-draft' as const,leaves:ready};
}

// Always re-evaluate the demonstrations before previewing an answer.
export function previewAnswer(question:string,yes:unknown[],no:unknown[],answer:unknown){
  const result=compareBranches(question,yes,no);
  if(result.state==='clarify')return result;
  if(answer!=='yes'&&answer!=='no')return {state:'ask',question:result.question,approved:false,executable:false};
  return {state:'review',question:result.question,answer,branch:result[answer],approved:false,executable:false};
}

type Comparison=ReturnType<typeof compareTree>|ReturnType<typeof compareExamples>|ReturnType<typeof compareBranches>;
type Identity={id:string;sha256?:string};
export function historyOf(value:unknown):Identity[]{
  const prior=value as Comparison&{previous?:Identity[]};
  if((value as {kind?:unknown})?.kind==='teaching-history'){
    const file=value as {version:number;entries:Identity[]};
    if(!plain(file,['version','kind','entries'])||file.version!==1||!Array.isArray(file.entries)||
      !file.entries.length||file.entries.length>512||file.entries.some(x=>!plain(x,['id','sha256'])))
      throw Error('Invalid teaching history.');
    return mergeIdentities([],file.entries);
  }
  if(!prior||prior.version!==1||prior.approved!==false||prior.executable!==false||
     !['tree-draft','tree-clarification','conditional-draft','conditional-clarification','workflow-clarification','workflow-draft'].includes(prior.kind)||
     !Array.isArray(prior.sources)||prior.sources.length<3||prior.sources.length>maxDemos||
     (prior.previous!==undefined&&!Array.isArray(prior.previous)))
    throw Error('Use a complete previous comparison with source identities.');
  if((prior.previous?.length??0)>512||prior.sources.some(s=>s?.media!==undefined&&
     (typeof s.media?.sha256!=='string'||!/^[a-f0-9]{64}$/.test(s.media.sha256))))
    throw Error('Invalid comparison history or recording digest.');
  return mergeIdentities(prior.previous??[],prior.sources.map(s=>({id:s?.id,sha256:s?.media?.sha256})));
}
export function mergeIdentities(current:Identity[],incoming:Identity[]){
  const identities:Identity[]=[];
  for(const item of [...current,...incoming]){
    if(!item||typeof item.id!=='string'||!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(item.id)||
       item.sha256!==undefined&&(typeof item.sha256!=='string'||!/^[a-f0-9]{64}$/.test(item.sha256)))
      throw Error('Invalid comparison identity.');
    if(!identities.some(x=>x.id===item.id&&x.sha256===item.sha256))
      identities.push({id:item.id,...(item.sha256?{sha256:item.sha256}:{})});
    if(identities.length>512)throw Error('Comparison history limit reached.');
  }
  return identities;
}
export function requireFresh(previous:Identity[],held:Demo[]){
  for(const d of held)if(previous.some(p=>p.id===d.id||p.sha256&&p.sha256===d.media?.sha256))
    throw Error('Choose fresh validation examples. Move reviewed runs to teaching or set them aside.');
}
