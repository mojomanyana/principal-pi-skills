// Portfolio scheduling stays separate from the personal queue. Each project goal
// uses the existing Director ledger, approvals, worker tokens and reservations.
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync,lstatSync,renameSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {PlanningSnapshot,type RunPin} from './evidence.mts';
import {planMemory,type PlanMemory} from '../knowledge/store.mts';
import {Director} from '../director.mts';
import {signature} from './inputs.mts';

export const jobs={
  routing:{units:1,owner:'demo-1',args:['--test','checks/release-plan.test.mjs']},
  teaching:{units:1,owner:'demo-2',args:['--test','experiments/teaching/tests.mts']},
} as const;
export type Job=keyof typeof jobs;
export type Calendar={priority:number;notBefore:number;due:number};
export type Goal=Calendar & {id:string;title:string;steps:Job[];after:string[];limit:number;reviewLast:boolean;memory?:PlanMemory};
type View=ReturnType<Director['status']>;
type Replacement={id:string;seq:number;inputs:string};
type Entry={bad:string[];originalSignature:string;lab?:RunPin;replaces?:Replacement;successor?:string;view:View,spec:Goal,changed:boolean,memory?:"current"|"review"|"upstream"};
const scheduleTag='[calendar-v1] ';
export type Ticket={id:string;task:Job;units:number;token:string;claimSeq:number};
const sha=(b:string|Buffer)=>createHash('sha256').update(b).digest('hex');
function check(ok:unknown,msg:string):asserts ok{if(!ok)throw Error(msg);}
function calendar(c:Calendar):Calendar{
  check(Number.isInteger(c.priority)&&c.priority>=1&&c.priority<=5,'priority must be 1 to 5');
  check([c.notBefore,c.due].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=8640000000000000)&&c.due>c.notBefore,'invalid scheduling window');
  return {priority:c.priority,notBefore:c.notBefore,due:c.due};
}
function validate(goal:Goal){
  check(goal&&Array.isArray(goal.steps)&&goal.steps.length>0&&new Set(goal.steps).size===goal.steps.length&&
    goal.steps.every(job=>typeof job==='string'&&Object.hasOwn(jobs,job)),'choose distinct known checks');
  check(typeof goal.reviewLast==='boolean'&&(!goal.reviewLast||goal.steps.length>1),'reviewLast requires prerequisites');
  check(Array.isArray(goal.after)&&goal.after.length===new Set(goal.after).size&&!goal.after.includes(goal.id),'invalid dependencies');
  check(Number.isSafeInteger(goal.limit)&&goal.limit>=goal.steps.reduce((sum,key)=>sum+jobs[key].units,0),'insufficient goal budget');
  calendar(goal);
}
const tasks=(spec:Goal)=>spec.steps.map((id,i)=>({id,project:jobs[id].owner,needs:i?[spec.steps[i-1]]:[],
  ...(spec.reviewLast&&i===spec.steps.length-1?{reviewBefore:true as const}:{})}));
// The board offers a next action without disclosing case IDs or source text.
// Full proposals are computed only on explicit private review.
function recovery(item:Entry){
  if(item.successor)return;
  const causes:string[]=[];
  if(item.changed)causes.push('inputs');
  if(item.bad.length)causes.push('receipts');
  if(item.memory==='review')causes.push('support');
  if(item.memory==='upstream')causes.push('prerequisites');
  if(!causes.length)return;
  const action=item.view.lease||item.view.state==='reconcile'?'settle':
    item.memory==='upstream'?'relink':item.memory==='review'?'review-memory':
    item.changed?'review-inputs':'repeat-checks';
  return {action,causes};
}
type Verified=Awaited<ReturnType<PlanningSnapshot['verify']>>;
const slots=2;
export class Portfolio{
  private ledger:Director;
  private calendar:DatabaseSync;
  private logs:string;
  private clock:()=>number;
  private bookie:string;
  constructor(folder:string,clock=Date.now,bookie=folder){
    this.bookie=bookie;
    this.clock=clock;
    this.logs=join(folder,'proof');
    mkdirSync(this.logs,{recursive:true,mode:0o700});
    this.ledger=new Director(join(folder,'portfolio.sqlite'),clock);
    this.calendar=new DatabaseSync(join(folder,'scheduler-lock.sqlite'));
    this.calendar.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS service_window (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL,
        started INTEGER NOT NULL, cutoff INTEGER NOT NULL, stopped INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS launches (
        goal TEXT NOT NULL, claim INTEGER NOT NULL, child INTEGER NOT NULL, started INTEGER NOT NULL,
        PRIMARY KEY(goal,claim)
      )`);
  }
  close(){this.ledger.close();this.calendar.close();}
  // All access through this adapter is serialized, including across processes.
  // No lock remains open while a child runs. A crash while changing dates leaves
  // a paused goal, and can never approve work.
  private transaction<T>(fn:(snapshot:PlanningSnapshot)=>T){
    this.calendar.exec('BEGIN IMMEDIATE');
    let snapshot:PlanningSnapshot|undefined;
    try{
      snapshot=new PlanningSnapshot(this.bookie,this.clock());
      const result=fn(snapshot);
      this.calendar.exec('COMMIT');
      return result;
    }
    catch(e){this.calendar.exec('ROLLBACK');throw e;}
    finally{snapshot?.close();}
  }
  private entries(snapshot:PlanningSnapshot){return Portfolio.read(this.ledger.db,this.ledger.list(),snapshot,this.logs);}
  private static read(db:DatabaseSync,views:View[],snapshot:PlanningSnapshot,logs:string){
    const all=new Map<string,Entry>();
    const pins=new Map<boolean,string>();
    for(const view of views){
      const origin=db.prepare('SELECT body FROM events WHERE id=? AND seq=1').get(view.id);
      const data=origin&&JSON.parse(String(origin.body)).manifest;
      check(data?.version===1&&sha(JSON.stringify(data))===view.inputs,'unknown portfolio goal');
      const spec:Goal=data.goal;
      validate(spec);
      check(spec.id===view.id&&view.limit===spec.limit&&JSON.stringify(tasks(spec))===JSON.stringify(view.tasks.map(t=>({
        id:t.id,project:t.project,needs:t.needs,...(t.reviewBefore?{reviewBefore:true}:{})}))), 'task identity changed');
      // Only a reserved, numeric calendar record can amend a schedule. The
      // revision change and new dates share the same durable pause event.
      const pauses=db.prepare("SELECT body FROM events WHERE id=? AND kind='pause' ORDER BY seq DESC");
      for(const event of pauses.iterate(view.id)){
        const text=JSON.parse(String(event.body)).steer?.text;
        if(typeof text==='string'&&text.startsWith(scheduleTag)){
          Object.assign(spec,calendar(JSON.parse(text.slice(scheduleTag.length))));break;
        }
      }
      const research=false;
      if(!pins.has(research)){
        try{pins.set(research,signature(research));}catch{pins.set(research,'');}
      }
      const bad=view.tasks.filter(t=>t.stage==='passed'&&!Portfolio.verify(logs,t.evidence)).map(t=>t.id);
      const entry:Entry={view,spec,bad,originalSignature:data.signature,changed:!data.signature||data.signature!==pins.get(research)};
      if(data.lab!==undefined)entry.lab=data.lab;
      if(spec.memory!==undefined||data.memoryHash!==undefined||data.lab!==undefined){
        entry.memory='review';
        try{
          if(spec.memory&&snapshot.fingerprint(spec.memory)===data.memoryHash&&
            (data.lab===undefined||snapshot.current(data.lab)))entry.memory='current';
        }catch{/* An unavailable record holds only this plan and its descendants. */}
      }
      if(data.replaces)entry.replaces=data.replaces;
      all.set(view.id,entry);
    }
    // The new goal and the retirement of the old scheduling candidate are
    // derived from one immutable creation event, including after a crash.
    for(const entry of all.values())if(entry.replaces){
      const old=all.get(entry.replaces.id);
      check(old&&old!==entry&&!old.successor&&old.view.inputs===entry.replaces.inputs&&
        old.view.seq>=entry.replaces.seq,'Invalid replacement history');
      old.successor=entry.view.id;
      old.memory='review';
    }
    // Propagate even through already completed goals. Do not alter approvals
    // or erase their evidence when a later knowledge check fails.
    const downstream=new Map<string,Entry[]>(),holds:Entry[]=[];
    for(const item of all.values()){
      if(item.memory==='review')holds.push(item);
      for(const parent of item.spec.after){
        const children=downstream.get(parent)??[];
        children.push(item);downstream.set(parent,children);
      }
    }
    for(const item of holds)for(const child of downstream.get(item.view.id)??[]){
      if(child.memory==='review'||child.memory==='upstream')continue;
      child.memory='upstream';holds.push(child);
    }
    return all;
  }
  create(input:Goal){return this.#save(input);}
  async createFromRun(input:Goal,selection:unknown){
    const goal=structuredClone(input);
    check(goal.memory,'Select the procedure and its optional finding');
    const before=new PlanningSnapshot(this.bookie,this.clock());
    try{
      const verified=await before.verify(goal.memory,selection);
      return this.#save(goal,verified);
    }finally{before.close();}
  }
  #save(input:Goal,verified?:{pin:RunPin;memoryHash:string}){
    return this.transaction(snapshot=>{
      validate(input);
      check(Object.keys(input).every(k=>['id','title','steps','after','limit','reviewLast','priority','notBefore','due','memory'].includes(k)),
        'Unknown plan field. Use memory with scopes and refs to select evidence');
      const {id,title,steps,after,limit,reviewLast}=input;
      check(typeof title==='string'&&title.trim()===title,'use a nonempty title without padding');
      const entries=this.entries(snapshot);
      check(after.every(dep=>entries.has(dep)&&!entries.get(dep)?.successor),'dependencies must name existing portfolio goals without replacements');
      const goal:Goal={id,title,steps,after,limit,reviewLast,...calendar(input)};
      let memoryHash:string|undefined;
      if(input.memory!==undefined){
        goal.memory=planMemory(input.memory);
        try{memoryHash=snapshot.fingerprint(goal.memory);}
        catch{throw Error('Choose current confirmed Bookie records and include all supporting projects');}
      }
      if(verified)check(memoryHash===verified.memoryHash&&snapshot.current(verified.pin),'Lab evidence changed before saving');
      const manifest={version:1,goal,signature:signature(false),...(memoryHash?{memoryHash}:{}),
        ...(verified?{lab:verified.pin}:{})};
      return this.ledger.apply(id,{type:'create',title,limit,tasks:tasks(goal),manifest,inputs:sha(JSON.stringify(manifest))},0).status;
    });
  }
  private proposal(snapshot:PlanningSnapshot,all:Map<string,Entry>,item:Entry,verified?:Verified){
    const {spec,view}=item;
    const issue=recovery(item);
    check(issue&&issue.action!=='settle','Resolve holds or settle active work first');
    const after=spec.after.map(id=>{
      let parent=all.get(id);
      const visited=new Set<string>();
      while(parent?.successor){
        check(!visited.has(parent.view.id),'Replacement cycle');
        visited.add(parent.view.id);parent=all.get(parent.successor);
      }
      check(parent&&!recovery(parent)&&!parent.successor,
        'Replace prerequisite plans first');
      return parent.view.id;
    });
    const support=spec.memory?snapshot.latest(spec.memory):undefined;
    const revisions=support?.memory.refs.flatMap((ref,i)=>{
      const prior=spec.memory!.refs[i];
      return ref.revision===prior.revision?[]:[{...ref,previous:prior.revision}];
    })??[];
    check(item.memory!=='review'||revisions.length,'Restore the original evidence or review it manually');
    let lab=item.lab;
    if(lab&&revisions.length){
      check(verified&&verified.memoryHash===support?.hash&&verified.pin.outcome===lab.outcome&&
        verified.pin.id!==lab.id&&snapshot.current(verified.pin),'Verify a new completed run first');
      lab=verified.pin;
    }else check(!verified&&(!lab||snapshot.current(lab)),'Lab evidence changed. Review again.');
    const affected=[...all.values()].filter(v=>!v.successor&&v.spec.after.includes(view.id))
      .map(v=>v.view.id).sort();
    const replaces={id:view.id,seq:view.seq,inputs:view.inputs!};
    const change={replaces,revisions,after,...(lab?{lab}:{}),previousAfter:spec.after,signature:signature(false),
      causes:issue.causes,previousSignature:item.originalSignature,invalidChecks:item.bad,affected,
      ...(verified?{previousRun:item.lab!.id}:{}),
      memoryHash:support?.hash,parents:after.map(id=>({id,seq:all.get(id)!.view.seq,inputs:all.get(id)!.view.inputs}))};
    const id=spec.id.slice(0,49)+'-r-'+sha(JSON.stringify(change)).slice(0,12);
    check(!all.has(id),'Replacement ID already exists');
    const goal:Goal={...spec,id,after,...(support?{memory:support.memory}:{})};
    validate(goal);
    const preview={...change,goal,previousSpend:view.spent,newLimit:goal.limit,
      reusedSteps:0,approved:false,publish:false};
    return {...preview,digest:sha(JSON.stringify(preview))};
  }
  private checkedRecovery(snapshot:PlanningSnapshot,id:string,allowed?:string[]){
    const all=this.entries(snapshot),item=all.get(id);
    check(item,'Unknown plan');
    const info=recovery(item);
    check(info,'Refresh the board. No outstanding evidence issue on this plan.');
    if(allowed)check(!item.spec.memory||item.spec.memory.scopes.every(s=>allowed.includes(s)),
      'Select all supporting projects in Workflow review first.');
    check(info.action!=='settle','Settle the active or uncertain check before replacing this plan.');
    return {all,item};
  }
  // Lab replay can be asynchronous. Do it outside the scheduler transaction.
  // The save path obtains the lock again and rechecks the exact verified pin.
  private async alternative(id:string,allowed?:string[]){
    const task=this.transaction(snapshot=>{
      const {item}=this.checkedRecovery(snapshot,id,allowed);
      if(!item.lab||item.memory!=='review'||!item.spec.memory)return;
      const support=snapshot.latest(item.spec.memory);
      check(support.memory.refs.some((ref,i)=>ref.revision!==item.spec.memory!.refs[i].revision),
        'Restore the exact lab checkpoint or confirm a revised procedure and complete a new simulation.');
      return {memory:support.memory,previous:item.lab};
    });
    if(!task)return;
    const reader=new PlanningSnapshot(this.bookie,this.clock());
    try{return await reader.alternative(task.memory,task.previous);}
    finally{reader.close();}
  }
  async recoveryPreview(id:string,allowed?:string[]){
    const verified=await this.alternative(id,allowed);
    return this.transaction(snapshot=>{
      const {all,item}=this.checkedRecovery(snapshot,id,allowed);
      return this.proposal(snapshot,all,item,verified);
    });
  }
  async recoveries(){
    const ids=this.transaction(snapshot=>{
      const all=this.entries(snapshot),ordered=new Set<string>(),seen=new Set<string>();
      function visit(item:Entry){
        if(seen.has(item.view.id))return;
        seen.add(item.view.id);
        for(const parent of item.spec.after){
          const entry=all.get(parent);
          if(entry)visit(entry);
        }
        if(item.successor)visit(all.get(item.successor)!);
        if(recovery(item))ordered.add(item.view.id);
      }
      for(const item of all.values())visit(item);
      return [...ordered];
    });
    const result=[];
    for(const id of ids){
      try{result.push({id,preview:await this.recoveryPreview(id)});}
      catch(e){result.push({id,blocked:e instanceof Error?e.message:'Check the original evidence.'});}
    }
    return result;
  }
  async saveRecovery(id:string,digest:string,allowed?:string[]){
    const verified=await this.alternative(id,allowed);
    return this.transaction(snapshot=>{
      const {all,item}=this.checkedRecovery(snapshot,id,allowed);
      return this.stage(this.proposal(snapshot,all,item,verified),digest);
    });
  }
  private memoryProposal(snapshot:PlanningSnapshot,all:Map<string,Entry>,item:Entry){
    check(!item.changed&&!item.bad.length&&(item.memory==='review'||item.memory==='upstream'),
      'Use recoveries to review changed inputs or damaged evidence');
    return this.proposal(snapshot,all,item);
  }
  replacements(){
    return this.transaction(snapshot=>{
      const all=this.entries(snapshot);
      return [...all.values()].filter(x=>!x.successor&&(x.memory==='review'||x.memory==='upstream')).map(item=>{
        try{return {id:item.view.id,preview:this.memoryProposal(snapshot,all,item)};}
        catch{return {id:item.view.id,blocked:'Check the current decisions, prerequisite plans, inputs and outstanding leases.'};}
      });
    });
  }
  replace(id:string,digest:string){
    return this.transaction(snapshot=>{
      const all=this.entries(snapshot),item=all.get(id);
      check(item,'Unknown plan');
      return this.stage(this.memoryProposal(snapshot,all,item),digest);
    });
  }
  private stage(proposal:ReturnType<Portfolio['proposal']>,digest:string){
    check(digest===proposal.digest,'Stale replacement preview');
    const {goal,signature,memoryHash,replaces}=proposal;
    const manifest={version:1,goal,signature,replaces,...(memoryHash?{memoryHash}:{}),...(proposal.lab?{lab:proposal.lab}:{})};
    return this.ledger.apply(goal.id,{type:'create',title:goal.title,limit:goal.limit,tasks:tasks(goal),
      manifest,inputs:sha(JSON.stringify(manifest))},0).status;
  }
  change(id:string,seq:number,dates:Calendar){
    return this.transaction(()=>{
      const g=this.ledger.status(id);
      check(!g.lease&&g.state!=='review','pause and settle active work first');
      const body=JSON.stringify(calendar(dates));
      return this.ledger.apply(id,{type:'pause',text:scheduleTag+body},seq).status;
    });
  }
  control(id:string,seq:number,action:'approve'|'pause'|'steer',reason=''){
    return this.transaction(snapshot=>{
      const s=this.ledger.status(id);
      check(s.state!=='review','goal is complete');
      check(['approve','pause','steer'].includes(action),'invalid control');
      if(action==='approve'){
        check(s.state==='needs-approval','approval is not pending');
        const entry=this.entries(snapshot).get(id)!;
        check(entry.memory!=='review'&&entry.memory!=='upstream','Review plan memory before approval');
        check(!entry.changed,'inputs changed, create a fresh plan');
        check(!entry.bad.length,'Review missing or damaged evidence before approval');
        const cost=s.tasks.filter(t=>t.stage==='waiting').reduce((n,t)=>n+jobs[t.id as Job].units,0);
        check(cost<=s.remaining,'remaining work exceeds budget');
        return this.ledger.apply(id,{type:'approve',revision:s.revision},seq).status;
      }
      check(typeof reason==='string'&&!reason.trim().startsWith(scheduleTag.trim()),'reserved schedule record');
      return this.ledger.apply(id,{type:action,text:reason},seq).status;
    });
  }
  private store(bytes:Buffer){
    check(bytes.length>0&&bytes.length<=4*1024*1024,'invalid evidence size');
    const hash=sha(bytes),path=join(this.logs,hash+'.log');
    // Every portfolio writer holds the same SQLite lock from the existence
    // check through rename. A same-directory rename also works without hard
    // links on Windows cloud-backed volumes. Never repair a damaged receipt.
    if(lstatSync(path,{throwIfNoEntry:false})){
      check(this.valid(hash),'existing evidence failed verification');
      return hash;
    }
    const part=join(this.logs,randomUUID()+'.part');
    writeFileSync(part,bytes,{flag:'wx',mode:0o600,flush:true});
    try{
      check(!lstatSync(path,{throwIfNoEntry:false}),'evidence appeared outside the scheduler lock');
      renameSync(part,path);
    }catch(error){unlinkSync(part);throw error;}
    check(this.valid(hash),'stored evidence failed verification');
    return hash;
  }
  private valid(hash?:string){return Portfolio.verify(this.logs,hash);}
  private static verify(logs:string,hash?:string){
    if(!hash||!/^[a-f0-9]{64}$/.test(hash))return false;
    try{
      const path=join(logs,hash+'.log'),stat=lstatSync(path);
      return stat.isFile()&&stat.size<=4*1024*1024&&sha(readFileSync(path))===hash;
    }catch{return false;}
  }
  private schedule(snapshot:PlanningSnapshot){return Portfolio.rank(this.entries(snapshot),this.clock());}
  private static rank(entries:Map<string,Entry>,now:number){
    const verified=new Map<string,boolean>();
    const ready=(id:string):boolean=>{
      if(verified.has(id))return verified.get(id)!;
      verified.set(id,false);
      const x=entries.get(id);
      if(!x||x.changed||x.memory==='review'||x.memory==='upstream'||x.view.state!=='review'||x.bad.length||!x.view.tasks.every(t=>t.stage==='passed')||!x.spec.after.every(ready))return false;
      verified.set(id,true);return true;
    };
    const running=[...entries.values()].filter(x=>x.view.lease||x.view.state==='reconcile').length;
    const goals=[...entries.values()].map(({view:g,spec,changed,memory,successor,replaces})=>{
      const waitingFor=spec.after.filter(id=>!ready(id));
      const entry=entries.get(g.id)!,bad=entry.bad,repair=recovery(entry);
      const next=g.eligible[0] as Job|undefined;
      const reason=g.state==='lease-expired'||g.state==='reconcile'?'settlement':
        successor?'superseded':memory==='review'?'memory-review':memory==='upstream'?'upstream-memory':changed?'changed-inputs':bad.length?'invalid-evidence':waitingFor.length?'dependency':g.state!=='ready'?g.state:
        now<spec.notBefore?'scheduled':!next||jobs[next].units>g.remaining?'budget':
        running>=slots?'at-capacity':'eligible';
      return {id:g.id,title:g.title,seq:g.seq,revision:g.revision,state:g.state,reason,...(successor?{successor}:{}),...(replaces?{replaces:replaces.id}:{}),...(memory?{memory}:{}),waitingFor,bad,changed,next,...(repair?{recovery:repair}:{}),
        ...calendar(spec),after:spec.after,steps:spec.steps,reviewLast:spec.reviewLast,
        overdue:g.state!=='review'&&now>spec.due,active:g.lease?.task??null,
        held:g.tasks.find(t=>t.stage==='uncertain'||t.stage==='blocked')?.id??null,leaseUntil:g.lease?.until??null,
        spent:g.spent,reserved:g.lease?.units??0,remaining:g.remaining,limit:g.limit,
        receipts:g.tasks.filter(t=>t.evidence).map(t=>({task:t.id,stage:t.stage,sha:t.evidence}))};
    }).sort((a,b)=>Number(b.overdue)-Number(a.overdue)||b.priority-a.priority||a.due-b.due||a.id.localeCompare(b.id));
    return {goals,slots,running,order:goals.filter(g=>g.reason==='eligible').map(g=>g.id),publish:false};
  }
  // Observer connection. No scheduler lock, credentials or writes. The full
  // claims, event notes, receipts and inputs never enter the web projection.
  static observe(folder:string,now=Date.now(),bookie=folder){
    const path=join(folder,'portfolio.sqlite');
    if(!existsSync(path))return;
    const db=new DatabaseSync(path,{readOnly:true});
    const snapshot=new PlanningSnapshot(bookie,now);
    try{
      db.exec('BEGIN');
      const views:View[]=[];
      for(const row of db.prepare('SELECT id,body FROM goals').iterate()){
        const head=JSON.parse(String(row.body));
        const latest=db.prepare('SELECT seq,body FROM events WHERE id=? ORDER BY seq DESC LIMIT 1').get(row.id);
        check(latest&&latest.seq===head.seq&&head.id===row.id,'missing event');
        const view:View=JSON.parse(String(latest.body));
        check(view.id===row.id&&view.seq===head.seq,'inconsistent history');
        if(view.lease&&view.lease.until<=now)view.state='lease-expired';
        views.push(view);
      }
      const board=Portfolio.rank(Portfolio.read(db,views,snapshot,join(folder,'proof')),now);
      return {...board,goals:board.goals.map(({receipts,bad,changed,steps,after,reviewLast,revision,remaining,recovery,...safe})=>
        recovery?{...safe,recovery:{action:recovery.action}}:safe)};
    }finally{snapshot.close();db.close();}
  }
  board(){return this.transaction(snapshot=>this.schedule(snapshot));}
  // Local operator only. A PID is a hint for inspection, never proof that the
  // process or any of its descendants have stopped. Keep it out of projections.
  inspect(id:string){
    return this.transaction(snapshot=>{
      const entry=this.entries(snapshot).get(id);
      const s=this.ledger.status(id);
      const row=this.ledger.db.prepare("SELECT seq,at,body FROM events WHERE id=? AND kind='claim' ORDER BY seq DESC LIMIT 1").get(id);
      const claim=row&&JSON.parse(String(row.body)) as View|undefined;
      const lease=claim?.lease;
      const launch=row&&this.calendar.prepare('SELECT child,started FROM launches WHERE goal=? AND claim=?').get(id,row.seq);
      const held=s.tasks.find(t=>t.stage==='uncertain'||t.stage==='blocked');
      const retryUnits=s.tasks.filter(t=>t.stage==='waiting'||t===held).reduce((n,t)=>n+jobs[t.id as Job].units,0);
      const action=s.state==='lease-expired'?'expire':
        s.lease?'wait':held?.stage==='uncertain'?retryUnits<=s.remaining?'verify-before-retry-or-retire':'verify-before-retire':
        entry?.successor?'see-replacement':entry?.memory==='review'||entry?.memory==='upstream'?'review-memory':
        entry?.changed||entry?.bad.length?'review-recovery':
        held?retryUnits<=s.remaining?'review-before-retry':'budget-exhausted':s.state==='needs-approval'?'review-approval':'none';
      return {id,seq:s.seq,state:s.state,spent:s.spent,reserved:s.lease?.units??0,remaining:s.remaining,
        ...(entry?.successor?{successor:entry.successor}:{}),
        ...(entry&&recovery(entry)?{recovery:recovery(entry)}:{}),
        ...(entry?.memory?{memory:entry.memory,support:entry.spec.memory}:{}),
        ...(entry?.lab?{lab:{id:entry.lab.id,head:entry.lab.head,outcome:entry.lab.outcome,simulation:true}}:{}),
        held:held?.id??null,action,latestAttempt:row&&lease?{
          task:lease.task,claimSeq:Number(row.seq),claimedAt:Number(row.at),leaseUntil:lease.until,
          worker:lease.worker,childPid:launch?Number(launch.child):null,startedAt:launch?Number(launch.started):null
        }:null};
    });
  }
  history(id:string,after=0){
    return this.transaction(()=>this.ledger.events(id,after).map(e=>({
      seq:e.seq,at:e.at,action:e.kind,state:e.summary.state,revision:e.summary.revision,
      ...(e.kind==='pause'&&e.summary.steer?.text?.startsWith(scheduleTag)?
        {schedule:calendar(JSON.parse(e.summary.steer.text.slice(scheduleTag.length)))}:
        e.kind==='steer'||e.kind==='pause'?{note:e.summary.steer?.text}:{}),
      task:e.summary.lease?.task,spent:e.summary.spent
    })));
  }
  retry(id:string,seq:number,task:Job,note:string,retire=false){
    return this.transaction(()=>{
      const s=this.ledger.status(id);
      check(!s.lease&&s.tasks.some(t=>t.id===task&&['blocked','uncertain'].includes(t.stage)),'select a settled failure');
      check(typeof note==='string'&&note.trim()&&note.length<=300&&!/[\x00-\x1f]/.test(note),'record the operator check');
      const cost=s.tasks.filter(t=>t.stage==='waiting'||t.id===task).reduce((n,t)=>n+jobs[t.id as Job].units,0);
      if(retire)check(s.tasks.some(t=>t.id===task&&t.stage==='uncertain'),'only an uncertain job can be retired');
      else check(Object.hasOwn(jobs,task)&&cost<=s.remaining,'insufficient retry budget');
      check(seq===s.seq,'stale command');
      const evidence=this.store(Buffer.from(JSON.stringify({id,seq,task,note})));
      return this.ledger.apply(id,{type:'reconcile',task,outcome:retire?'blocked':'retry',note,evidence},seq).status;
    });
  }
  expire(id:string,seq:number){
    return this.transaction(()=>this.ledger.apply(id,{type:'expire'},seq).status);
  }
  private windowState(){
    const row=this.calendar.prepare('SELECT * FROM service_window WHERE singleton=1').get();
    if(!row)return;
    const now=this.clock(),started=Number(row.started),until=Number(row.cutoff);
    check(Number.isSafeInteger(started)&&Number.isSafeInteger(until)&&started<until,'Invalid service window');
    const state=row.stopped?'stopped':now>=until?'expired':now<started?'clock-error':'open';
    return {id:String(row.id),started,until,state};
  }
  window(){return this.transaction(()=>this.windowState());}
  openWindow(until:number){
    return this.transaction(()=>{
      const started=this.clock();
      check(Number.isSafeInteger(until)&&until>started&&until<=8640000000000000,'Choose a future cutoff');
      const prior=this.windowState();
      check(!prior||prior.state==='stopped'||prior.state==='expired','Resume or stop the existing service window first');
      this.calendar.prepare('INSERT OR REPLACE INTO service_window VALUES(1,?,?,?,0)').run(randomUUID(),started,until);
      return this.windowState()!;
    });
  }
  stopWindow(id:string){
    return this.transaction(()=>{
      check(this.windowState()?.id===id,'Stale service window');
      this.calendar.prepare('UPDATE service_window SET stopped=1 WHERE singleton=1').run();
      return this.windowState()!;
    });
  }
  private permitted(id:string){
    const w=this.windowState();
    return w?.id===id&&w.state==='open';
  }
  claim(windowId?:string):Ticket|undefined{
    return this.transaction(snapshot=>{
      if(windowId!==undefined&&!this.permitted(windowId))return;
      const board=this.schedule(snapshot),id=board.order[0];
      if(!id||windowId!==undefined&&!this.permitted(windowId))return;
      const g=board.goals.find(x=>x.id===id)!,task=g.next!,units=jobs[task].units;
      const {token,status}=this.ledger.apply(id,{type:'claim',task,units,ttlMs:300000,worker:'portfolio-'+process.pid},g.seq);
      return {id,task,units,token:token!,claimSeq:status.seq};
    });
  }
  // The portfolio lock covers both the receipt check and the subsequent write.
  // Director checks the token and lease a second time during settlement.
  private live(t:Ticket){
    const s=this.ledger.status(t.id);
    check(s.lease&&s.lease.task===t.task&&s.lease.units===t.units,'lost or mismatched claim');
    check(s.state!=='lease-expired','expired lease requires reconciliation');
    const row=this.ledger.db.prepare(`SELECT json_extract(body,'$.lease.hash') AS digest,
      (SELECT max(seq) FROM events WHERE id=? AND kind='claim') AS claim FROM goals WHERE id=?`).get(t.id,t.id);
    check(row&&row.claim===t.claimSeq&&typeof t.token==='string'&&row.digest===sha(t.token),'invalid lease receipt');
    return s;
  }
  launched(t:Ticket,pid:number){
    return this.transaction(()=>{
      this.live(t);
      check(Number.isSafeInteger(pid)&&pid>0,'invalid child process');
      this.calendar.prepare('INSERT INTO launches(goal,claim,child,started) VALUES(?,?,?,?)').run(t.id,t.claimSeq,pid,this.clock());
    });
  }
  acknowledge(t:Ticket){
    return this.transaction(()=>{
      const s=this.live(t);
      if(s.steer?.state==='queued')this.ledger.apply(t.id,{type:'ack',token:t.token},s.seq);
    });
  }
  settle(t:Ticket,passed:boolean,log:Buffer){
    return this.transaction(snapshot=>{
      let s=this.live(t);
      const current=this.schedule(snapshot).goals.find(g=>g.id===t.id)!;
      const valid=current.memory!=='review'&&current.memory!=='upstream'&&!current.changed&&!current.bad.length&&!current.waitingFor.length;
      if(s.steer?.state==='queued')s=this.ledger.apply(t.id,{type:'ack',token:t.token},s.seq).status;
      // Bind new evidence to this replacement attempt so identical output
      // cannot overwrite or depend on a damaged original receipt.
      const proof=current.replaces?Buffer.concat([log,Buffer.from('\n'+JSON.stringify({
        replacement:t.id,attempt:t.claimSeq,task:t.task})+'\n')]):log;
      const common={token:t.token,used:t.units,evidence:this.store(proof)};
      const stopping=s.steer?.state==='received';
      const result=valid&&passed?'passed':'blocked';
      return this.ledger.apply(t.id,stopping&&!s.steer?.pauseOnly?
        {type:'stop',...common,note:'Instruction changed. Check the result before retrying.'}:
        {type:stopping?'drain':'finish',...common,result,note:!valid?'Prior evidence changed':passed?'Verified fixed job':'Job failed'},s.seq).status;
    });
  }
}
