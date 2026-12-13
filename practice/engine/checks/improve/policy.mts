// Bounded shadow search over reminder timing. Inputs are completed event histories.
// No code generation, live alerts or access to the Director command interface.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {compareAdvice,policy,readTimeline} from '../attention-replay.mts';
import {score} from '../shadow.mts';

export type Rows=ReturnType<typeof readTimeline>;
export type Sample={rows:Rows,labels:number[]};
export type Dataset={source:'scripted'|'dashboard',training:Sample[],heldOut:Sample[]};
export const hash=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
export const windows=Object.freeze([0,250,500,1000,2500,5000]);
export const enabled=(value:number)=>windows.includes(value);
export function check(ok:unknown,msg:string):asserts ok{if(!ok)throw Error(msg);}

const sources=['./policy.mts','./data.mts','../attention-replay.mts','../attention.mts','../shadow.mts'];
const implementation=hash(JSON.stringify(sources.map(p=>hash(readFileSync(new URL(p,import.meta.url))))));
type Decision=ReturnType<typeof compareAdvice>['decisions'][number];
type Trace={events:number;decisions:Decision[];steps:{at:number;settled:boolean}[]};
function trace(rows:Rows):Trace{
  const {events,decisions}=compareAdvice(rows);
  const steps=rows.map(({summary,at})=>({at,settled:!summary.lease&&summary.state!=='ready'}));
  check(steps.at(-1)?.settled,'Replay requires a settled history');
  return {events,decisions,steps};
}

// Evaluate in causal order. A new event at exactly the deadline comes after the
// timer. A final blocker can absorb the first gap only if it covers every task.
function simulate(t:Trace,windowMs:number){
  check(enabled(windowMs),'Unsupported delay');
  const delivered:{seq:number;delayMs:number}[]=[];
  const grouped:{seq:number;into:number;delayMs:number}[]=[];
  let index=0,pending:Decision|undefined;
  const elapsed=(d:Decision,now:number)=>now-t.steps[d.seq-1].at;
  for(const [i,{at,settled}] of t.steps.entries()){
    const d=t.decisions[index]?.seq===i+1?t.decisions[index++]:undefined;
    if(pending){
      const wait=elapsed(pending,at);
      if(wait>=windowMs){
        delivered.push({seq:pending.seq,delayMs:windowMs});pending=undefined;
      }else if(d||settled){
        if(d?.code==='blocked'&&pending.tasks.every(id=>d.tasks.includes(id)))
          grouped.push({seq:pending.seq,into:d.seq,delayMs:wait});
        else delivered.push({seq:pending.seq,delayMs:wait});
        pending=undefined;
      }
    }
    if(!d)continue;
    if(d.code==='gap'&&windowMs>0&&!settled)pending=d;
    else delivered.push({seq:d.seq,delayMs:0});
  }
  check(!pending&&delivered.length+grouped.length===t.decisions.length,'Incomplete replay');
  const immediate=new Set(delivered.filter(x=>x.delayMs===0).map(x=>x.seq));
  check(t.decisions.every(d=>d.code==='gap'||immediate.has(d.seq)),'A protected decision was delayed');
  return {delivered,grouped};
}

export function preview(rows:Rows,windowMs:number){
  const t=trace(rows);
  return {mode:'shadow',automaticAction:false,windowMs,events:t.events,original:t.decisions.map(d=>d.seq),...simulate(t,windowMs)};
}

type Prepared=ReturnType<typeof prepare>;
function prepare({rows,labels}:Sample){
  check(rows.length<=50,'Only histories of up to 50 events can be labelled');
  const replay=trace(rows);
  score(rows.length,[],labels);
  return {replay,labels};
}
function evaluate(data:Prepared[],windowMs:number){
  const total={windowMs,matched:0,missed:0,extra:0,reminders:0,merged:0,maxDelayMs:0,totalDelayMs:0,loss:0};
  const perHistory=data.map(({replay,labels})=>{
    const {delivered,grouped}=simulate(replay,windowMs);
    const predicted=delivered.map(d=>d.seq);
    const {matched,missed,unnecessary}=score(replay.events,predicted,labels);
    total.matched+=matched.length;
    total.missed+=missed.length;
    total.extra+=unnecessary.length;
    total.reminders+=predicted.length;
    total.merged+=grouped.length;
    for(const d of [...delivered,...grouped]){
      total.maxDelayMs=Math.max(total.maxDelayMs,d.delayMs);
      total.totalDelayMs+=d.delayMs;
    }
    return {missed,unnecessary,reminders:predicted.length};
  });
  total.loss=100*total.missed+5*total.extra+total.reminders;
  return {total,perHistory};
}

type Run=ReturnType<typeof evaluate>;
function regressions(base:Run,choice:Run){
  return choice.perHistory.filter((c,i)=>{
    const b=base.perHistory[i];
    return c.reminders>b.reminders||c.missed.some(n=>!b.missed.includes(n))||
      c.unnecessary.some(n=>!b.unnecessary.includes(n));
  }).length;
}

function usable(group:Prepared[]){
  return group.some(h=>h.replay.decisions.some(d=>d.code==='gap'));
}

// Partition by a fingerprint of everything the reminder selector can observe.
// Absolute times, goal names, worker names, notes and user labels have no effect.
export function shape(rows:Rows){
  const {steps,decisions}=trace(rows);
  const ids=new Map<string,number>();
  for(const d of decisions)for(const id of d.tasks)if(!ids.has(id))ids.set(id,ids.size);
  return hash(JSON.stringify([steps.map(s=>[s.at-steps[0].at,s.settled]),
    decisions.map(d=>[d.seq,d.code,d.tasks.map(id=>ids.get(id))])]));
}

export function propose(data:Dataset,revision=0,currentMs=0){
  check(Number.isSafeInteger(revision)&&revision>=0&&enabled(currentMs),'Invalid shadow revision');
  const {training,heldOut,source}=data;
  check(source==='scripted'||source==='dashboard','Unknown evidence source');
  check(training.length+heldOut.length<=96&&training.length&&heldOut.length,'Need 2 to 96 histories with both training and held-out examples');
  const train=training.map(prepare);
  const baseline=evaluate(train,currentMs);
  const candidates=windows.map(ms=>evaluate(train,ms)).map(run=>({
    ...run.total,regressions:regressions(baseline,run)
  }));
  // Freeze one policy using only training loss and delay before consulting holdout labels.
  const chosen=candidates.filter(r=>r.regressions===0)
    .sort((a,b)=>a.loss-b.loss||a.totalDelayMs-b.totalDelayMs||a.windowMs-b.windowMs)[0];
  const shapes=[...training,...heldOut].map(h=>shape(h.rows));
  check(new Set(shapes).size===shapes.length,'Duplicate observation across or within partitions');
  const test=heldOut.map(prepare);
  const control=evaluate(test,currentMs),candidate=evaluate(test,chosen.windowMs);
  const worse=regressions(control,candidate);
  const reasons:string[]=[];
  if(!usable(train)||!usable(test))reasons.push('A partition has no first-gap example');
  if(chosen.loss>=baseline.total.loss)reasons.push('No strict training improvement');
  if(worse)reasons.push('Held-out regression');
  const count=(items:Sample[])=>items.reduce((sum,v)=>sum+v.rows.length,0);
  const report={format:1,mode:'shadow',automaticAction:false,policy,implementation,revision,currentMs,
    source,evidence:hash(JSON.stringify(data)),windowMs:chosen.windowMs,
    training:{histories:train.length,events:count(training),control:baseline.total,candidates},
    heldOut:{histories:test.length,events:count(heldOut),control:control.total,selected:candidate.total,regressions:worse},
    eventEvaluations:count(training)*(windows.length+1)+count(heldOut)*2,
    modelCalls:0,eligibleForShadow:!reasons.length,reasons};
  return {id:hash(JSON.stringify(report)),report};
}
export type Proposal=ReturnType<typeof propose>;
export const isCurrent=(proposal:Proposal)=>proposal.report.implementation===implementation;

// Keep the chosen delay fixed. Only the simulated gaps between already
// recorded decisions change. No relabeling, retraining or registry writes.
export function stress(data:Dataset){
  const {report}=propose(data);
  const frozen=data.heldOut.map(prepare);
  const scenarios=[0.5,1,2].map(scale=>{
    const samples=frozen.map(({replay,labels})=>({labels,replay:{...replay,
      steps:replay.steps.map(step=>{
        const at=Math.round((step.at-replay.steps[0].at)*scale);
        check(Number.isSafeInteger(at)&&at>=0,'Invalid rescaled time');
        return {...step,at};
      })
    }}));
    const control=evaluate(samples,report.currentMs),candidate=evaluate(samples,report.windowMs);
    const worse=regressions(control,candidate);
    return {scale,control:control.total,selected:candidate.total,regressions:worse,
      result:worse?'regression':candidate.total.loss<control.total.loss?'gain':'no-gain'};
  });
  const verdict=scenarios.some(s=>s.regressions)?'regression':
    report.eligibleForShadow&&scenarios.every(s=>s.result==='gain')?'consistent-gain':'hold';
  return {source:report.source,windowMs:report.windowMs,histories:frozen.length,scenarios,verdict,
    modelCalls:0,automaticAction:false,activation:false};
}
