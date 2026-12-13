import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';

type Stage = 'waiting'|'running'|'passed'|'blocked'|'uncertain';
export type Reuse={source:string;seq:number;inputs:string;items:{id:string;event:number;evidence:string}[];applied?:number};
type Task = { id:string; project:string; needs:string[]; stage:Stage; evidence?:string; note?:string; reviewBefore?:true;
  origin?:{goal:string;event:number} };
type Lease = { task:string; worker:string; hash:string; until:number; units:number };
type Goal = { id:string; title:string; revision:number; approved:number|null; seq:number; limit:number; spent:number; inputs?:string; reuse?:Reuse;
  tasks:Task[]; lease:Lease|null; steer:null|{text:string; state:'queued'|'received'|'effective'; pauseOnly?:boolean} };
type Command =
  | {type:'create'; title:string; limit:number; inputs?:string; manifest?:unknown; reuse?:Reuse; tasks:{id:string; project:string; needs:string[]; reviewBefore?:true}[]}
  | {type:'reuse'}
  | {type:'approve'; revision:number}
  | {type:'claim'; task:string; worker:string; units:number; ttlMs:number}
  | {type:'steer'|'pause'; text:string}
  | {type:'ack'; token:string}
  | {type:'finish'|'drain'; token:string; used:number; result:'passed'|'blocked'; evidence:string; note:string}
  | {type:'stop'; token:string; used:number; evidence:string; note:string}
  | {type:'expire'}
  | {type:'reconcile'; task:string; outcome:'passed'|'blocked'|'retry'; evidence:string; note:string}
  | {type:'invalidate'; task:string; note:string};

function need(value:unknown, why:string):asserts value { if(!value) throw Error(why); }
function name(s:string) {
  need(typeof s==='string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(s),'invalid identifier');
  return s;
}
function label(s:string) {
  need(typeof s==='string' && s.trim() && s.length<=300 && !/[\x00-\x1f]/.test(s),'expected a short single-line summary');
  return s.trim();
}
function units(n:number,min=0) {
  need(Number.isSafeInteger(n) && n>=min && n<=1_000_000_000,'invalid units');
  return n;
}
function proof(s:string) {
  need(typeof s==='string' && /^[a-f0-9]{64}$/.test(s),'expected lowercase SHA-256 evidence digest');
  return s;
}
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');

function create(id:string,c:Extract<Command,{type:'create'}>):Goal {
  need(Array.isArray(c.tasks) && c.tasks.length>0 && c.tasks.length<=100,'expected 1–100 tasks');
  const prior=new Set<string>();
  const tasks=c.tasks.map(t=>{
    need(!prior.has(name(t.id)),'duplicate task');
    need(Array.isArray(t.needs) && t.needs.every(n=>prior.has(name(n))) && new Set(t.needs).size===t.needs.length,
      'dependencies must name distinct earlier tasks');
    prior.add(t.id);
    need(t.reviewBefore===undefined || (t.reviewBefore===true && t.needs.length>0),'review milestone needs prerequisites');
    return {id:t.id,project:name(t.project),needs:[...t.needs],stage:'waiting' as const,
      ...(t.reviewBefore?{reviewBefore:true as const}:{})};
  });
  return {id,title:label(c.title),revision:1,approved:null,seq:0,limit:units(c.limit,1),spent:0,tasks,lease:null,steer:null,
    ...(c.inputs!==undefined?{inputs:proof(c.inputs)}:{})};
}
function task(g:Goal,id:string) {
  const t=g.tasks.find(t=>t.id===id);
  need(t,'unknown task');return t;
}
const ready=(g:Goal,t:Task)=>t.stage==='waiting' && t.needs.every(n=>task(g,n).stage==='passed');
const effective=(g:Goal)=>{if(g.steer)g.steer.state='effective';};
function view(g:Goal,now:number) {
  const {lease,...rest}=g;
  const expired=lease && now>=lease.until;
  const uncertain=g.tasks.some(t=>t.stage==='uncertain');
  const allowed=g.approved===g.revision && !lease && !uncertain && g.spent<g.limit;
  const pending=!!g.reuse && !g.reuse.applied;
  const eligible=allowed&&!pending?g.tasks.filter(t=>ready(g,t)).map(t=>t.id):[];
  const state=expired?'lease-expired':uncertain?'reconcile':lease?(g.steer && g.steer.state!=='effective'?'stopping':'running'):
    g.approved!==g.revision?'needs-approval':g.tasks.every(t=>t.stage==='passed')?'review':
    g.spent>=g.limit?'budget-exhausted':pending||eligible.length?'ready':'blocked';
  return {...rest,state,eligible,remaining:g.limit-g.spent-(lease?.units||0),publish:false,
    lease:lease?{worker:lease.worker,task:lease.task,until:lease.until,units:lease.units}:null};
}

// The trusted local operator owns approvals. Workers report with a one-use receipt.
// No shell, model, publication, credential lookup or remote device is available here.
export class Director {
  db:DatabaseSync;
  clock:()=>number;
  constructor(path:string,clock=Date.now) {
    this.clock=clock;
    this.db=new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
    this.db.exec('CREATE TABLE IF NOT EXISTS goals (id TEXT PRIMARY KEY, body TEXT NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS events (id TEXT NOT NULL REFERENCES goals(id), seq INTEGER NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(id,seq));');
  }
  close(){this.db.close();}
  #read(id:string):Goal|undefined {
    const row=this.db.prepare('SELECT body FROM goals WHERE id=?').get(name(id));
    return row?JSON.parse(String(row.body)):undefined;
  }
  status(id:string) {const g=this.#read(id);need(g,'unknown goal');return view(g,this.clock());}
  list(){return this.db.prepare('SELECT id FROM goals ORDER BY id').all().map(row=>this.status(String(row.id)));}
  events(id:string,after=0) {
    return this.db.prepare('SELECT seq,at,kind,body FROM events WHERE id=? AND seq>? ORDER BY seq LIMIT 100').all(name(id),units(after))
      .map(row=>({seq:row.seq,at:row.at,kind:row.kind,summary:JSON.parse(String(row.body))}));
  }
  // Check the named source again inside the write transaction. Files and impact
  // classification are checked by the supervisor outside this ledger.
  #sourceReady(g:Goal){
    const r=g.reuse;
    if(!r)return true;
    const source=this.#read(r.source);
    return !!source && !source.reuse && source.seq===r.seq && source.inputs===r.inputs &&
      view(source,this.clock()).state==='review' && r.items.every(item=>{
        const t=source.tasks.find(t=>t.id===item.id);
        return t?.stage==='passed' && !t.origin && t.evidence===item.evidence;
      });
  }
  apply(id:string,c:Command,expectedSeq:number) {
    name(id);units(expectedSeq);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const now=this.clock(), old=this.#read(id);
      need((old?.seq??0)===expectedSeq,'stale command, refresh status');
      let token:string|undefined;
      let g:Goal;
      if(c.type==='create') {
        need(!old,'goal exists');g=create(id,c);
        if(c.reuse!==undefined){
          const r=c.reuse;
          need(g.inputs && c.manifest && r && !r.applied && Array.isArray(r.items) &&
            r.items.length>0 && r.items.length<g.tasks.length && r.source!==id,'invalid reuse plan');
          const seen=new Set<string>();
          const items=r.items.map(x=>{
            const t=task(g,name(x.id));
            need(!seen.has(t.id) && !t.reviewBefore && t.id!=='gate' && t.needs.every(d=>seen.has(d)),
              'reuse requires a dependency-closed set without the gate');
            seen.add(t.id);
            const row=this.db.prepare('SELECT kind,body FROM events WHERE id=? AND seq=?').get(name(r.source),units(x.event,1));
            need(row&&(row.kind==='finish'||row.kind==='drain')&&x.event<=r.seq,'no original completion');
            const claim=this.db.prepare('SELECT body FROM events WHERE id=? AND seq=?').get(r.source,x.event-1);
            need(claim&&JSON.parse(String(claim.body)).lease?.task===t.id,'not the original task event');
            const original=JSON.parse(String(row.body)) as Goal;
            const match=task(original,t.id);
            need(match.project===t.project&&match.stage==='passed'&&match.evidence===x.evidence,
              'source evidence mismatch');
            return {id:t.id,event:x.event,evidence:proof(x.evidence)};
          });
          g.reuse={source:name(r.source),seq:units(r.seq,1),inputs:proof(r.inputs),items};
          need(this.#sourceReady(g),'source goal changed');
        }
      } else {
        need(old,'unknown goal');g=old;
        const l=g.lease;
        if(l && now>=l.until && c.type!=='expire') throw Error('expired lease requires reconciliation');
        if(c.type==='approve'||c.type==='claim'||c.type==='reuse')need(this.#sourceReady(g),'source goal changed');
        switch(c.type) {
          case 'reuse':{
            const r=g.reuse;
            need(r&&!r.applied&&!l&&g.approved===g.revision&&g.tasks.every(t=>t.stage==='waiting'),
              'reuse requires an approved fresh draft');
            for(const item of r.items){
              const t=task(g,item.id);
              need(ready(g,t)&&!t.reviewBefore,'invalid reuse order');
              t.stage='passed';t.evidence=item.evidence;
              t.origin={goal:r.source,event:item.event};t.note='Verified previous evidence';
            }
            r.applied=g.seq+1;
            if(g.tasks.some(t=>t.reviewBefore&&ready(g,t))){g.approved=null;g.revision++;}
            break;
          }
          case 'approve':
            need(!l && !g.tasks.some(t=>t.stage==='uncertain'),'unsettled work');
            need(c.revision===g.revision && g.approved===null,'wrong or already approved revision');
            g.approved=c.revision;break;
          case 'claim': {
            const t=task(g,c.task);
            need(view(g,now).eligible.includes(t.id),'task not eligible');
            need(units(c.units,1)<=g.limit-g.spent,'reservation exceeds remaining budget');
            need(units(c.ttlMs,1000)<=3600000,'lease exceeds one hour');
            token=randomBytes(32).toString('hex');
            g.lease={hash:hash(token),task:t.id,worker:name(c.worker),until:now+c.ttlMs,units:c.units};
            t.stage='running';break;
          }
          case 'pause':
          case 'steer':
            need(!l || !g.steer || g.steer.state==='effective','previous steering still pending');
            g.approved=null;g.revision++;
            g.steer={text:label(c.text),state:l?'queued':'effective',...(c.type==='pause'?{pauseOnly:true}:{})};
            break;
          case 'ack':
          case 'stop':
          case 'drain':
          case 'finish': {
            need(l && typeof c.token==='string' && hash(c.token)===l.hash,'invalid lease receipt');
            if(c.type==='ack') {
              need(g.steer?.state==='queued','no queued instruction');g.steer.state='received';break;
            }
            if(c.type==='stop') need(g.steer?.state==='received','worker must acknowledge steering first');
            else {
              if(c.type==='drain') need(g.steer?.pauseOnly && g.steer.state==='received','only acknowledged pauses can retain a result');
              else need(g.approved===g.revision,'steering pending, stop before resuming');
              need(['passed','blocked'].includes(c.result),'invalid result');
            }
            need(units(c.used)<=l.units,'usage exceeds reservation');
            const t=task(g,l.task);
            t.stage=c.type==='stop'?'blocked':c.result;
            t.evidence=proof(c.evidence);t.note=label(c.note);
            if(t.stage==='passed'&&!this.#sourceReady(g)){
              t.stage='blocked';t.note='Source goal changed. Start a clean run.';
            }
            g.spent+=c.used;g.lease=null;effective(g);
            // Stop at the milestone in the same transaction as its final prerequisite.
            // An acknowledged pause or changed instruction already revoked approval.
            if(g.approved!==null && t.stage==='passed' &&
              g.tasks.some(next=>next.reviewBefore && next.needs.includes(t.id) && ready(g,next))){
              g.approved=null;g.revision++;
            }
            break;
          }
          case 'expire':
            need(l && now>=l.until,'no expired lease');
            task(g,l.task).stage='uncertain';
            g.spent+=l.units;g.lease=null;g.approved=null;g.revision++;
            break;
          case 'reconcile':{
            const t=task(g,c.task);
            need(!l && (t.stage==='uncertain'||t.stage==='blocked'),'no unsettled task');
            need(['passed','blocked','retry'].includes(c.outcome),'invalid reconciliation');
            need(!g.reuse || c.outcome!=='passed','selective checks require fresh execution');
            t.stage=c.outcome==='retry'?'waiting':c.outcome;
            t.evidence=proof(c.evidence);t.note=label(c.note);
            g.approved=null;g.revision++;effective(g);break;
          }
          case 'invalidate':{
            need(!l && !g.tasks.some(t=>t.stage==='uncertain'),'settle active work first');
            need(!g.reuse||g.reuse.applied,'create a new draft to change pending reuse');
            const changed=new Set([task(g,c.task).id]);
            for(const t of g.tasks) if(changed.has(t.id)||t.needs.some(n=>changed.has(n))) {
              changed.add(t.id);t.stage='waiting';delete t.evidence;delete t.origin;t.note=label(c.note);
            }
            g.approved=null;g.revision++;break;
          }
          default:throw Error('unknown command');
        }
      }
      g.seq++;
      const status=view(g,now);
      this.db.prepare('INSERT INTO goals VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(id,JSON.stringify(g));
      // Retain the input manifest once, in the same transaction as the goal.
      let event=status;
      if(c.type==='create' && c.manifest!==undefined){
        need(c.manifest && hash(JSON.stringify(c.manifest))===g.inputs,'manifest digest mismatch');
        event=Object.assign({},status,{manifest:c.manifest});
      }
      this.db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(id,g.seq,now,c.type,JSON.stringify(event));
      this.db.exec('COMMIT');
      return {status,...(token?{token}:{})};
    } catch(e) {this.db.exec('ROLLBACK');throw e;}
  }
}
