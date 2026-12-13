// Exercise the same feedback handler and import commands used for personal
// reviews. All inputs, labels, approvals and registry state here are synthetic.
import assert from 'node:assert/strict';
import {writeFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Director} from '../../projects/pi-director/director.mts';
import {plan} from '../plans.mts';
import {dashboardData} from './data.mts';
import {hash,type Proposal} from './policy.mts';

import {compareAdvice,readTimeline,timelineKey} from '../attention-replay.mts';
import {run,type evaluate} from './cli.mts';

const timings=[120,220,380,440,510,650,720,810,920,1250,1550,1800,2100,2600,4000,8000];
const ids=timings.map((_,i)=>'synthetic-gap-'+i);

async function reviews(base:string,requireEarly=new Set<string>()){
  mkdirSync(base);
  const file=join(base,'queue.sqlite');
  let at=1_800_000_000_000;
  const db=new Director(file,()=>at);
  try{
    for(const [i,id] of ids.entries()){
      db.apply(id,plan('quick'),0);
      db.apply(id,{type:'approve',revision:1},1);
      for(const task of ['routing','teaching']){
        const seq=db.status(id).seq;
        const {token}=db.apply(id,{type:'claim',task,worker:'fixture',units:1,ttlMs:300000},seq);
        at+=task==='routing'?400:timings[i];
        db.apply(id,{type:'finish',token:token!,used:1,result:'blocked',
          evidence:'e'.repeat(64),note:'synthetic-private-note'},seq+1);
      }
    }
  }finally{db.close();}
  // Bind the fictional labels directly to their Director timeline. No server,
  // port, dashboard session or personal feedback directory is needed.
  const folder=join(base,'feedback');
  mkdirSync(folder,{mode:0o700});
  for(const [i,id] of ids.entries()){
    const labels=timings[i]<1000&&!requireEarly.has(id)?[1,6]:[1,4,6];
    const rows=readTimeline(file,id);
    assert.equal(rows.length,6);
    const {policy,grouped:{predicted,evaluation},candidate}=compareAdvice(rows,labels);
    const record=JSON.stringify({version:2,source:'queue',id,seq:rows.length,timeline:timelineKey('queue',rows),
      labels,predicted,evaluation,policy,candidate:{predicted:candidate.predicted,...candidate.evaluation!}});
    writeFileSync(join(folder,hash(record)+'.json'),record,{flag:'wx',mode:0o600});
  }
  assert.equal(readdirSync(join(base,'feedback')).length,ids.length);
}

function snapshot(base:string){
  const files=['queue.sqlite',...readdirSync(join(base,'feedback')).sort().map(n=>join('feedback',n))];
  return files.map(n=>[n,hash(readFileSync(join(base,n)))]);
}

function command(args:string[],failure?:RegExp){
  if(failure){assert.throws(()=>run(args),failure);return;}
  const text=JSON.stringify(run(args));
  assert.doesNotMatch(text,/synthetic-gap-|synthetic-private-note/);
  return JSON.parse(text);
}

export async function feedbackProof(){
  const root=mkdtempSync(join(tmpdir(),'principal-feedback-'));
  try{
    const base=join(root,'example'),adverse=join(root,'counterexample');
    const db=join(root,'shadow.sqlite');
    await reviews(base);
    const before=snapshot(base);
    const assess=(dir:string)=>command(['evaluate','--feedback',dir]) as ReturnType<typeof evaluate>;
    const fit=assess(base);
    assert.equal(fit.verdict,'improved');
    assert.ok(fit.remindersAvoided>0&&fit.additionalMisses===0);
    assert.deepEqual(readdirSync(root),['example']);
    const {heldOut}=dashboardData(base);
    const testIds=new Set(heldOut.map(h=>h.rows[0].summary.id));
    // Only the second arm changes labels. Never use its scores to refit.
    await reviews(adverse,testIds);
    const alternate=snapshot(adverse),veto=assess(adverse);
    assert.deepEqual(veto.training,fit.training);
    assert.equal(veto.windowMs,fit.windowMs);
    assert.equal(veto.verdict,'regression');
    assert.ok(veto.additionalMisses>0);
    const draft=(dir:string)=>command(['propose',db,'--feedback',dir]) as Proposal;
    const first=draft(base),second=draft(adverse);
    assert.deepEqual(first.report.training,second.report.training);
    assert.deepEqual(first.report.heldOut,fit.heldOut);
    const stress=command(['stress','--feedback',base]);
    const counter=command(['stress','--feedback',adverse]);
    assert.equal(stress.windowMs,fit.windowMs);
    assert.equal(counter.verdict,'regression');
    assert.equal(stress.activation,false);
    const activate=(id:string,dir:string,fail?:RegExp)=>
      command(['activate',db,id,'--confirm-shadow','--feedback',dir],fail);
    activate(second.id,adverse,/held by evaluation/);
    activate(first.id,adverse,/changed/);
    assert.equal(command(['status',db]).revision,0);
    assert.equal(activate(first.id,base).revision,1);
    const example=heldOut.find(h=>h.labels.length===2)!.rows[0].summary.id;
    const preview=()=>command(['preview',db,join(base,'queue.sqlite'),example]);
    assert.deepEqual(preview().delivered.map((d:{seq:number})=>d.seq),[1,6]);
    assert.equal(command(['rollback',db,'1','--confirm-rollback']).active,null);
    assert.deepEqual(preview().delivered.map((d:{seq:number})=>d.seq),[1,4,6]);
    assert.deepEqual(snapshot(base),before);
    assert.deepEqual(snapshot(adverse),alternate);
    return {labels:'synthetic',histories:ids.length,training:fit.training.histories,heldOut:fit.heldOut.histories,
      windowMs:fit.windowMs,matched:fit.heldOut.selected.matched,missed:fit.heldOut.selected.missed,
      extraBefore:fit.heldOut.control.extra,extraAfter:fit.heldOut.selected.extra,
      totalAddedDelayMs:fit.addedDelayMs,maxDelayMs:fit.heldOut.selected.maxDelayMs,
      counterexampleMisses:veto.additionalMisses,counterexampleVetoed:true,staleEvidenceRejected:true,
      shadowRolledBack:true,unchangedInputs:true,modelCalls:0,automaticAction:false};
  }finally{rmSync(root,{force:true,recursive:true});}
}
