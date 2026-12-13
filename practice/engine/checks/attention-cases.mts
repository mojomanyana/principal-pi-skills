// Scripted operator preferences for replay. These are fixtures, never collected feedback.
import assert from 'node:assert/strict';
import {Director} from '../projects/pi-director/director.mts';

type Command=Parameters<Director['apply']>[1];
type Tasks=Extract<Command,{type:'create'}>['tasks'];
type Scenario={name:string;rows:{seq:number;at:number;summary:ReturnType<Director['status']>}[];labels:number[]};
const independent:Tasks=[
  {id:'checkpoint',project:'demo-1',needs:[]},
  {id:'bridge',project:'demo-2',needs:[]}
];

function record(name:string,labels:number[],run:(ops:{
  claim:(task:string)=>string;
  check:(task:string,result?:'passed'|'blocked',ms?:number)=>void;
  apply:(command:Command,ms?:number)=>void;
  approve:()=>void;
  retry:()=>void;
})=>void,tasks=independent,limit=tasks.length+2):Scenario{
  let now=1_800_000_000_000,seq=0;
  const db=new Director(':memory:',()=>now);
  try{
    const apply=(command:Command,ms=1000)=>{
      now+=ms;
      const result=db.apply(name,command,seq);
      seq=result.status.seq;
      return result.token;
    };
    const approve=()=>apply({type:'approve',revision:db.status(name).revision});
    const claim=(task:string)=>apply({type:'claim',task,units:1,worker:'fixture',ttlMs:300_000})!;
    const check=(task:string,result:'passed'|'blocked'='passed',ms=1000)=>{
      const token=claim(task);
      apply({type:'finish',token,used:1,result,note:'Scripted check',evidence:'a'.repeat(64)},ms);
    };
    const retry=()=>apply({type:'reconcile',task:'checkpoint',outcome:'retry',
      evidence:'b'.repeat(64),note:'Confirmed previous worker stopped'});
    apply({type:'create',title:'Scripted release review',limit,tasks});
    approve();
    run({claim,check,apply,approve,retry});
    const rows=db.events(name).map(e=>({seq:Number(e.seq),at:Number(e.at),summary:e.summary}));
    assert.equal(rows.length,seq);
    assert.ok(labels.every((n,i)=>rows[n-1]?.seq===n && (!i || n>labels[i-1])));
    return {name,rows,labels};
  }finally{db.close();}
}

export function scenarios():Scenario[]{
  return [
    // All runs need the initial approval. A slow check ending inside its lease needs no rescue.
    // There are no intervening ledger events during the wait. Test live clock ticks separately.
    record('healthy-slow-check',[1],({check})=>{
      check('checkpoint','passed',299_000);check('bridge');
    }),
    // Start investigating the missing checkpoint immediately while independent work continues.
    // The successful handoff and quality check add no new problem to that request.
    record('early-blocker',[1,4],({check})=>{
      check('checkpoint','blocked');check('bridge','passed',120_000);check('quality');
    },[...independent,{id:'quality',project:'principal',needs:['bridge']},
      {id:'gate',project:'harness',needs:['checkpoint','quality'],reviewBefore:true}]),
    // A distinct second blocker minutes later changes the scope of the repair.
    record('separate-blockers',[1,4,6],({check})=>{
      check('checkpoint','blocked');check('bridge','blocked',180_000);
    }),
    // Contrasting preference. For a quick preflight, review both failures together
    // when the second settles two seconds later. An immediate warning may be noise here.
    record('batch-preflight',[1,6],({check})=>{
      check('checkpoint','blocked');check('bridge','blocked');
    }),
    // A lost worker needs inspection. Confirming it stopped still requires retry approval.
    record('expired-worker',[1,4,5],({claim,apply,retry,approve,check})=>{
      claim('checkpoint');apply({type:'expire'},300_001);retry();approve();check('checkpoint');check('bridge');
    }),
    // Wait until the pause has drained before asking whether to resume.
    record('pause-drained',[1,6],({claim,apply,approve,check})=>{
      const token=claim('checkpoint');
      apply({type:'pause',text:'Wait for my review'});apply({type:'ack',token});
      apply({type:'drain',token,used:1,result:'passed',note:'Completion observed',evidence:'c'.repeat(64)});
      approve();check('bridge');
    }),
    // Steering blocks the in-flight result. Inspect it first, then approve the retry.
    record('steered-retry',[1,6,7],({claim,apply,retry,approve,check})=>{
      const token=claim('checkpoint');
      apply({type:'steer',text:'Recheck recovery before continuing'});apply({type:'ack',token});
      apply({type:'stop',token,used:1,note:'Result held',evidence:'d'.repeat(64)});
      retry();approve();check('checkpoint');check('bridge');
    }),
    // A reservation can be refunded. Escalate when the only unit is spent with work left.
    record('budget-exhausted',[1,4],({check})=>check('checkpoint'),independent,1),
    // Scoring the evidence requires a second review after the last prerequisite settles.
    record('review-gate',[1,6],({check,approve})=>{
      check('checkpoint');check('bridge');approve();check('gate');
    },[...independent,{id:'gate',project:'harness',needs:['checkpoint','bridge'],reviewBefore:true}])
  ];
}
