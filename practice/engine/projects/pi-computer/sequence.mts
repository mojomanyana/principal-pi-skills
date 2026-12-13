// One confirmed, local simulation phase per transaction. No configurable adapter.
import {createHash,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {Knowledge,PlanSnapshot,planMemory,type Ref} from '../pi-director/knowledge/store.mts';
import {evaluateRuns,type Sample} from '../../checks/improve/experience.mts';
import {match} from './rehearse.mts';
import {Operator,paths,type Action,type Screen,type LabSurface} from './operator.mts';
import type {Workflow} from '../pi-director/knowledge/teaching.mts';

type Observation='clear'|'blocked'|'carry';
type Evidence={phase:number;previous:string;source:string|null;facts:number;unresolved:number;checksum:string};
type Case={status:'clear'|'blocked';saved:Evidence|null;inspected:boolean;source:string|null;facts:number;unresolved:number};
type Step={action:string;target:string;intent:string};
type Route={branch:string;surface:LabSurface;steps:Step[]};
type Phase={ref:Ref;routes:Route[]};
type Receipt={phase:number;observation:Observation;input:Case;surface:LabSurface;branch:string;
  output:Case;verified:number;previous:string;digest:string};
type Run={id:string;receipts:Receipt[];head:string;complete:boolean};
type Request=Record<string,unknown>;
const safe={simulation:true,deviceActions:0,recordedMedia:false,approvedForExecution:false,publish:false};
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function need(value:unknown):asserts value{if(!value)throw Error('Unavailable or changed lab request');}
function fields(input:unknown,keys:string[]):asserts input is Request{
  need(input&&typeof input==='object'&&Object.getPrototypeOf(input)===Object.prototype&&
    Object.keys(input).every(k=>keys.includes(k)));
}
function identifier(v:unknown):string{need(typeof v==='string'&&/^[0-9a-f]{32}$/.test(v));return v;}
function program(){
  return hash(['./sequence.mts','./operator.mts','./rehearse.mts','../pi-director/knowledge/store.mts',
    '../pi-director/knowledge/teaching.mts','../../checks/improve/experience.mts'].map(file=>
    createHash('sha256').update(readFileSync(new URL(file,import.meta.url))).digest('hex')));
}
function routes(p:Workflow['paths']):Route[]{
  const leaves:Record<string,Step[]>='routes' in p?p.routes:'steps' in p?{steps:p.steps}:{yes:p.yes,no:p.no};
  const result=Object.entries(leaves).map(([branch,steps])=>{
    const route=match(steps);
    need(route.surface);
    return {branch,surface:route.surface,steps};
  });
  need(result.length>0&&new Set(result.map(r=>r.surface)).size===result.length);
  return result;
}
function bind(base:string,ref:Ref,scopes:string[],finding?:Ref){
  const snap=new PlanSnapshot(base,Date.now());
  const book=new Knowledge(base,{readOnly:true});
  try{
    const memory=snap.fingerprint({refs:finding?[ref,finding]:[ref],scopes});
    const view=book.reviewWorkflows(scopes,ref);
    need('review' in view&&view.review?.state==='confirmed'&&view.review.components);
    const phases=view.review.components.map(item=>({ref:item.ref,routes:routes(item.paths)}));
    let facts=0,unresolved=0,source:string|null=null;
    if(finding){
      const found=book.execute({op:'inspect',scope:finding.scope,id:finding.id,scopes});
      need('body' in found&&found.body?.research&&found.status==='current'&&found.state==='confirmed'&&
        isDeepStrictEqual(found.ref,finding));
      source=found.body.research.sha256;
      facts=found.body.research.facts.length;unresolved=found.body.research.unresolved;
    }
    return {phases,facts,unresolved,source,binding:hash({memory,program:program()})};
  }finally{book.close();snap.close();}
}
type Context=ReturnType<typeof bind>;
function choose(phase:Phase,input:Case){
  // The meaning comes solely from the entire matched route, never the wording
  // or polarity of a user's question. No fallback from blocked to clear.
  const by=(surface:LabSurface)=>phase.routes.find(r=>r.surface===surface);
  if(input.status==='clear')return by('lab-clear');
  if(input.saved&&!input.inspected&&by('lab-recovery'))return by('lab-recovery');
  return by('lab');
}
// Only the fictional summary, issue and evidence screens exist here. A second
// phase must supply the actual diagnostic produced in the earlier receipt.
function labCase(input:Case,surface:LabSurface,phase:number,previous:string){
  let screen:Screen='summary',cursor=0;
  const output={...input};
  function move(action:Action){
    const next=paths[surface][cursor++];
    need(next&&next.from===screen&&next.action===action);
    if(action==='close-review')need(output.status==='clear'&&!output.unresolved);
    if(action==='show-issues'){
      need(output.status==='blocked');
      if(surface==='lab'){
        const evidence={phase,previous,source:input.source,facts:input.facts,unresolved:input.unresolved};
        output.saved={...evidence,checksum:hash(evidence)};
        output.inspected=false;
      }
    }
    if(action==='inspect-copy'){
      need(output.saved&&!output.inspected);
      const {checksum,...evidence}=output.saved;
      need(checksum===hash(evidence)&&evidence.phase<phase&&evidence.facts===input.facts&&
        evidence.unresolved===input.unresolved&&evidence.source===input.source);
      output.inspected=true;
    }
    screen=next.to;
  }
  function result(){
    need(screen==='summary'&&cursor===paths[surface].length);
    return output;
  }
  return {move,result,observe:()=>screen};
}
async function executePhase(route:Route,r:Receipt){
  const lab=labCase(r.input,route.surface,r.phase,r.previous);
  const operator=new Operator({surface:route.surface,observe:async()=>lab.observe(),navigate:async action=>lab.move(action)});
  for(const step of route.steps){
    const p=await operator.prepare();
    need(p.action===step.action&&p.target===step.target&&p.intent===step.intent);
    await operator.approve(p.code);
  }
  need(operator.complete&&operator.history.filter(e=>e.outcome==='verified').length===r.verified&&
    isDeepStrictEqual(lab.result(),r.output));
}
function plan(ctx:Context,run:Run,observation:unknown){
  const index=run.receipts.length,phase=ctx.phases[index],prior=run.receipts.at(-1);
  need(phase&&!run.complete&&(observation==='blocked'||observation==='clear'||observation==='carry'));
  need(observation!=='carry'||prior);
  const input:Case=observation==='carry'?prior!.output:{status:observation,saved:null,inspected:false,source:ctx.source,
    facts:ctx.facts,unresolved:ctx.unresolved};
  need(input.status!=='clear'||!input.unresolved);
  const route=choose(phase,input);
  if(!route)return;
  const {branch,surface}=route;
  const verified=paths[surface].length;
  const lab=labCase(input,surface,index+1,run.head);
  for(const step of paths[surface])lab.move(step.action);
  const output=lab.result();
  const data:Omit<Receipt,'digest'>={phase:index+1,observation,input,branch,surface,verified,output,previous:run.head};
  const receipt:Receipt={...data,digest:hash(data)};
  return {route,receipt,ref:phase.ref};
}
function fresh(ctx:Context,id:string):Run{
  return {id,receipts:[],head:hash([ctx.binding,id]),complete:false};
}
function append(ctx:Context,run:Run,receipt:Receipt):Run{
  return {id:run.id,receipts:[...run.receipts,receipt],head:receipt.digest,complete:receipt.phase===ctx.phases.length};
}
function restore(ctx:Context,row:Record<string,unknown>):Run{
  let run=fresh(ctx,identifier(row.id));
  const saved=JSON.parse(String(row.body));
  need(Array.isArray(saved.receipts)&&saved.receipts.length>0&&saved.receipts.length<=ctx.phases.length);
  for(const record of saved.receipts){
    const next=plan(ctx,run,record.observation);
    need(next&&isDeepStrictEqual(next.receipt,record));
    run=append(ctx,run,next.receipt);
  }
  need(isDeepStrictEqual(run,saved)&&run.head===row.head&&run.receipts.length===row.seq&&Number(run.complete)===row.finished);
  return run;
}
function samples(run:Run):Sample[]{
  return run.receipts.slice(1).map((r,i)=>({phase:r.phase,before:run.receipts[i].output.status,after:r.input.status}));
}
function summary(ctx:Context,run:Run){
  return {id:run.id,seq:run.receipts.length,total:ctx.phases.length,complete:run.complete,
    verified:run.receipts.reduce((n,s)=>n+s.verified,0),receipts:run.receipts,head:run.head};
}

// The lab writes only its own table. Reserving the Bookie writer prevents a
// component being revised between the final evidence check and the checkpoint.
export async function sequence(base:string,value:unknown){
  const common=['op','scopes','ref','finding'];
  fields(value,[...common,'id','observation','seq','expires','digest','confirmed']);
  const {op,observation}=value;
  const write=op==='advance';
  need(write||op==='preview'||op==='inspect');
  if(!write)fields(value,op==='inspect'?[...common,'id']:[...common,'id','observation']);
  const {refs:[ref,finding],scopes}=planMemory({scopes:value.scopes,refs:value.finding===undefined?[value.ref]:[value.ref,value.finding]});
  const path=join(base,'knowledge.sqlite'),stat=lstatSync(path);
  need(stat.isFile()&&stat.nlink===1);
  const db=new DatabaseSync(path,{readOnly:!write});
  try{
    db.exec('PRAGMA busy_timeout=0');
    if(write)db.exec('PRAGMA synchronous=FULL');
    db.exec(write?'BEGIN IMMEDIATE':'BEGIN');
    const ctx=bind(base,ref,scopes,finding);
    const group=hash([ref,finding,ctx.binding]);
    const exists=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lab_runs'").get();
    const get=(id:string)=>exists?db.prepare('SELECT * FROM lab_runs WHERE id=? AND scope_hash=?').get(id,group):undefined;
    const baseView={...safe,total:ctx.phases.length,facts:ctx.facts,unresolved:ctx.unresolved};
    if(op==='inspect'){
      const recent=(finished:number)=>exists?db.prepare('SELECT * FROM lab_runs WHERE scope_hash=? AND finished=? ORDER BY ordinal DESC LIMIT 50')
        .all(group,finished).map(row=>restore(ctx,row)):[];
      const active=recent(0),completed=recent(1);
      const selected=value.id===undefined?undefined:get(identifier(value.id));
      need(value.id===undefined||selected);
      const result={...baseView,state:'history' as const,runs:[...active,...completed].map(r=>summary(ctx,r)),
        selected:selected?summary(ctx,restore(ctx,selected)):undefined,
        evaluation:evaluateRuns(completed.reverse().map(samples))};
      db.exec('COMMIT');return result;
    }
    const id=value.id===undefined&&!write?randomBytes(16).toString('hex'):identifier(value.id);
    const row=get(id);
    const newRun=write?value.seq===0:value.id===undefined;
    need(newRun?!row:row);
    const run=row?restore(ctx,row):fresh(ctx,id);
    const next=plan(ctx,run,observation);
    if(!next){
      need(!write);
      db.exec('COMMIT');
      return {...baseView,state:'unsupported' as const,phase:run.receipts.length+1,verified:0};
    }
    const {receipt,route}=next;
    const expires=write?value.expires:Date.now()+60000;
    need(typeof expires==='number'&&Number.isSafeInteger(expires)&&Date.now()<expires&&expires<=Date.now()+60000);
    const preview={...baseView,state:'preview' as const,id,seq:run.receipts.length,expires,
      component:next.ref,phase:receipt.phase,branch:receipt.branch,surface:receipt.surface,
      observation:receipt.observation,input:receipt.input,output:receipt.output,steps:route.steps};
    const digest=hash([group,scopes,ctx.binding,run.head,preview]);
    if(!write){db.exec('COMMIT');return {...preview,digest};}
    need(value.confirmed===true&&value.seq===preview.seq&&value.digest===digest);
    await executePhase(route,receipt);
    need(bind(base,ref,scopes,finding).binding===ctx.binding&&Date.now()<expires);
    const updated=append(ctx,run,receipt);
    if(!exists)db.exec('CREATE TABLE lab_runs(ordinal INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,'+
      'scope_hash TEXT NOT NULL,seq INTEGER NOT NULL,head TEXT NOT NULL,finished INTEGER NOT NULL,body TEXT NOT NULL);'+
      'CREATE INDEX lab_history ON lab_runs(scope_hash,finished,ordinal)');
    if(row)need(db.prepare('DELETE FROM lab_runs WHERE id=? AND seq=? AND head=?').run(id,preview.seq,run.head).changes===1);
    db.prepare('INSERT INTO lab_runs(id,scope_hash,seq,head,finished,body) VALUES(?,?,?,?,?,?)')
      .run(id,group,updated.receipts.length,updated.head,Number(updated.complete),JSON.stringify(updated));
    db.exec('COMMIT');
    return {...baseView,state:'saved' as const,run:summary(ctx,updated)};
  }finally{db.close();}
}
