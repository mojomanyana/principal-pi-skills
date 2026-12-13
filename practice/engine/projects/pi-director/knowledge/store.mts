// Operator-owned, scoped Bookie memory. No automatic ingestion or context injection.
import {changes,teach,guidance,type Workflow} from './teaching.mts';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes} from 'node:crypto';
import {lstatSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {currentDeclaration,describe,readDeclaration,type Declaration} from '../../../checks/research/declaration.mts';

type Data=Record<string,unknown>;
export type Ref={scope:string,id:string,revision:number};
type Pin={goal:string,project:string,task:string,event:number,sha:string,inputs:string,at:number,
  origin?:{goal:string,event:number}};
type Body={kind:string,workflow?:Workflow,text:string,source?:Pin,research?:Declaration,parents:{id:string,revision:number}[],expiresAt?:number};
type Item={ref:Ref,state:'draft'|'confirmed'|'disputed',body:Body,updated:number};
type Lookup=(id:string,scopes:Set<string>)=>Item|undefined;
type Check='current'|'expired'|'source-unavailable'|'dependency-unavailable';
type Options={clock?:()=>number,readOnly?:boolean};

function requireValue(v:unknown,why:string):asserts v{if(!v)throw Error(why);}
function object(v:unknown,allowed:string[]):asserts v is Data{
  requireValue(v&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype&&
    Object.keys(v).every(k=>allowed.includes(k)),'Invalid command or field');
}
function scope(v:unknown){
  requireValue(typeof v==='string'&&/^(personal|ecosystem|(?:project|session):[a-z0-9][a-z0-9_-]{0,63})$/.test(v),'Name an exact scope');
  return v;
}
function select(v:unknown,owner?:string){
  if(v===undefined&&owner)return new Set([owner]);
  requireValue(Array.isArray(v)&&v.length>0&&v.length<=16,'Choose 1 to 16 scopes');
  const result=new Set(v.map(scope));
  requireValue(result.size===v.length&&(!owner||result.has(owner)),'Name each scope once, including the target');
  return result;
}
function identifier(id:unknown){
  requireValue(typeof id==='string'&&/^[a-f0-9]{32}$/.test(id),'Invalid item ID');
  return id;
}
function reference(v:unknown):Ref{
  object(v,['scope','id','revision']);
  requireValue(typeof v.revision==='number'&&Number.isSafeInteger(v.revision)&&v.revision>0,'Invalid revision');
  return {scope:scope(v.scope),id:identifier(v.id),revision:v.revision};
}
function name(v:unknown){
  requireValue(typeof v==='string'&&/^[a-z0-9][a-z0-9_-]{0,63}$/.test(v),'Invalid goal or task');
  return v;
}

// The practice engine has no production queue, SDK inventory or source pins.
// A memory record requiring any of these must be unavailable.
function verifier(lookup:Lookup,now:number){
  function pin(_goal:string,_task:string):Pin{throw Error('No external ledger in practice mode');}
  function check(item:Item,scopes:Set<string>):Check{
    const visited=new Set<string>();
    const active=new Set<string>();
    function verify(entry:Item):Check{
      const {body,ref}=entry;
      if(visited.has(ref.id))return 'current';
      if(active.has(ref.id)||active.size>=32||visited.size>=256||!scopes.has(ref.scope))return 'dependency-unavailable';
      if(body.expiresAt!==undefined&&body.expiresAt<=now)return 'expired';
      if(body.research&&!currentDeclaration(body.research,ref.scope,body.kind,body.text))return 'source-unavailable';
      if(body.source){
        try{
          const bound=pin(body.source.goal,body.source.task);
          if(!isDeepStrictEqual(body.source,bound))return 'source-unavailable';
        }catch{return 'source-unavailable';}
      }
      active.add(ref.id);
      for(const dependency of body.parents){
        const parent=lookup(dependency.id,scopes);
        if(!parent||!scopes.has(parent.ref.scope)||parent.ref.revision!==dependency.revision||
            parent.state!=='confirmed'||verify(parent)!=='current')return 'dependency-unavailable';
      }
      active.delete(ref.id);
      visited.add(ref.id);
      return 'current';
    }
    return verify(item);
  }
  return {pin,check};
}

// Procedures own an ordered list of pins, never a copy of the learned paths.
// Project only the current, independently confirmed components in the same read.
function components(item:Item,scopes:Set<string>,lookup:Lookup,now:number){
  if(item.body.kind!=='procedure')return;
  const pins=item.body.parents;
  if(pins.length<2||pins.length>8||new Set(pins.map(p=>p.id)).size!==pins.length)return;
  const result=[];
  for(const pin of pins){
    const v=lookup(pin.id,scopes);
    if(!v?.body.workflow||v.state!=='confirmed'||!v.ref.scope.startsWith('project:')||
      v.ref.revision!==pin.revision||(v.body.expiresAt!==undefined&&v.body.expiresAt<=now))return;
    result.push({ref:v.ref,workflow:v.body.workflow});
  }
  return result;
}

// Edges point from support to consumer. Do not emit disconnected links to hidden scopes.
function graphOf(entries:Item[]){
  const nodes=new Map<string,Data>();
  const edges:{from:string,to:string,relation:string}[]=[];
  for(const item of entries){
    const {id,revision,scope}=item.ref;
    const to='memory:'+id;
    nodes.set(to,{id:to,scope,revision,kind:item.body.kind});
    for(const parent of item.body.parents)edges.push({from:'memory:'+parent.id,to,relation:'depends-on'});
    const source=item.body.source;
    if(source){
      const from='receipt:'+source.goal+':'+source.task+':'+source.event;
      nodes.set(from,{id:from,kind:'receipt',...source});
      edges.push({from,to,relation:'supports'});
    }
    if(item.body.research){
      const {project,commit,sha256,file}=item.body.research;
      const from='manifest:'+project+':'+commit+':'+sha256;
      nodes.set(from,{id:from,kind:'manifest',project,commit,sha256,file});
      edges.push({from,to,relation:'supports'});
    }
  }
  requireValue(edges.every(edge=>nodes.has(edge.from)),'Incomplete memory graph');
  return {nodes:[...nodes.values()],edges};
}

function parse(row:Record<string,unknown>):Item{
  const ref=reference({scope:row.scope,id:row.id,revision:row.revision});
  const state=row.state;
  requireValue(state==='draft'||state==='confirmed'||state==='disputed','Invalid memory state');
  return {ref,state,updated:Number(row.updated),body:JSON.parse(String(row.body))};
}

// Pinning does not need to initialize a knowledge database. The CLI can call it first.
export function pinEvidence(base:string,input:unknown){
  object(input,['op','goal','task']);
  requireValue(input.op==='pin','Expected pin command');
  const source=verifier(()=>undefined,Date.now()).pin(name(input.goal),name(input.task));
  return {source,automaticAction:false};
}

export type PlanMemory={scopes:string[];refs:Ref[]};
export function planMemory(value:unknown):PlanMemory{
  object(value,['scopes','refs']);
  const scopes=select(value.scopes);
  requireValue([...scopes].every(s=>s.startsWith('project:')),'Only project memory can support a plan');
  requireValue(Array.isArray(value.refs)&&value.refs.length>0&&value.refs.length<=16,'Choose 1 to 16 memory references');
  const refs=value.refs.map(reference);
  requireValue(new Set(refs.map(r=>r.id)).size===refs.length&&refs.every(r=>scopes.has(r.scope)),
    'Select distinct memory references in named projects');
  return {scopes:[...scopes],refs};
}

// One lazy, read-only snapshot per planner operation. Do not open a personal
// store for unlinked plans or pass note text, paths or credentials to workers.
export class PlanSnapshot{
  private db?:DatabaseSync;
  private base:string;
  private now:number;
  constructor(base:string,now:number){this.base=base;this.now=now;}
  close(){this.db?.close();}
  private connection(){
    if(!this.db){
      const file=join(this.base,'knowledge.sqlite');
      requireValue(lstatSync(file).isFile(),'Missing Bookie store');
      const db=new DatabaseSync(file,{readOnly:true});
      try{db.exec('PRAGMA busy_timeout=500; BEGIN');this.db=db;}
      catch(err){db.close();throw err;}
    }
    return this.db;
  }
  // Suggest newer confirmed revisions only for the exact selected IDs.
  latest(input:PlanMemory){
    const memory=planMemory(input);
    const get=this.connection().prepare("SELECT revision FROM knowledge WHERE id=? AND scope=? AND state='confirmed'");
    const refs=memory.refs.map(ref=>{
      const revision=Number(get.get(ref.id,ref.scope)?.revision);
      requireValue(Number.isSafeInteger(revision)&&revision>=ref.revision,'Review supporting decisions first');
      return {...ref,revision};
    });
    const proposed={scopes:memory.scopes,refs};
    return {memory:proposed,hash:this.fingerprint(proposed)};
  }
  fingerprint(input:PlanMemory){
    const {refs,scopes}=planMemory(input);
    const selected=new Set(scopes),seen=new Map<string,Item>();
    const get=this.connection().prepare('SELECT * FROM knowledge WHERE id=? AND scope IN ('+scopes.map(()=>'?').join(',')+')');
    const lookup:Lookup=(id,allowed)=>{
      let item=seen.get(id);
      if(!item){
        const row=get.get(id,...scopes);
        if(!row)return;
        requireValue(seen.size<256,'Too many supporting records');
        item=parse(row);seen.set(id,item);
      }
      return allowed.has(item.ref.scope)?item:undefined;
    };
    const {check}=verifier(lookup,this.now);
    for(const ref of refs){
      const item=lookup(ref.id,selected);
      requireValue(item?.state==='confirmed'&&isDeepStrictEqual(item.ref,ref)&&
        check(item,selected)==='current','Unavailable plan memory');
    }
    // Also detect replacement of a record without a revision increment.
    const hash=createHash('sha256');
    for(const id of [...seen.keys()].sort())hash.update(JSON.stringify(seen.get(id)));
    return hash.digest('hex');
  }
}

export class Knowledge {
  private db:DatabaseSync;
  private base:string;
  private options:Options;
  constructor(base:string,options:Options={}){
    this.base=base;
    this.options=options;
    if(!options.readOnly)mkdirSync(base,{recursive:true,mode:0o700});
    this.db=new DatabaseSync(join(base,'knowledge.sqlite'),{readOnly:!!options.readOnly});
    try{
      this.db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;');
      if(!options.readOnly)this.db.exec(
        'PRAGMA secure_delete=ON; PRAGMA synchronous=FULL;'+
        'CREATE TABLE IF NOT EXISTS knowledge(id TEXT PRIMARY KEY,scope TEXT NOT NULL,revision INTEGER NOT NULL,'+
        'state TEXT NOT NULL,updated INTEGER NOT NULL,body TEXT NOT NULL);'+
        'CREATE INDEX IF NOT EXISTS knowledge_scope ON knowledge(scope,updated);'+
        'CREATE TABLE IF NOT EXISTS changes(id TEXT NOT NULL REFERENCES knowledge(id) ON DELETE CASCADE,'+
        'revision INTEGER NOT NULL,action TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(id,revision));');
    }catch(err){this.db.close();throw err;}
  }
  close(){this.db.close();}
  // Project only verified declarations. No free-form notes or private examples
  // are exposed through the research picker.
  reviewFindings(selection:unknown){
    const scopes=select(selection);
    requireValue([...scopes].every(s=>s.startsWith('project:')),'Use project scopes');
    const rows=this.db.prepare("SELECT * FROM knowledge WHERE scope IN ("+[...scopes].map(()=>'?').join(',')+
      ") AND state!='disputed' AND json_type(body,'$.research')='object' ORDER BY updated DESC,id LIMIT 101").all(...scopes);
    requireValue(rows.length<=100,'Narrow the selection');
    const findings=[];
    for(const row of rows){
      const item=parse(row),r=item.body.research;
      if(r&&currentDeclaration(r,item.ref.scope,item.body.kind,item.body.text)){
        findings.push({ref:item.ref,state:item.state,project:r.project,commit:r.commit,file:r.file,
          facts:r.facts,unresolved:r.unresolved});
      }
    }
    return {findings};
  }
  // The live dashboard requests a bounded projection separately from its shared
  // snapshot. Rebuild it under the writer lock before confirming a draft.
  reviewWorkflows(selection:unknown,requested?:unknown,confirmation?:unknown,repair?:{decision:unknown;preview:string;mode:"preview"|"stage"|"approve"}){
    const scopes=select(selection);
    requireValue([...scopes].every(s=>s.startsWith('project:')),'Use project scopes');
    const target=requested===undefined?undefined:reference(requested);
    const write=confirmation!==undefined;
    requireValue(!write||(!this.options.readOnly&&target&&typeof confirmation==='string'),'Invalid review confirmation');
    this.db.exec(write?'BEGIN IMMEDIATE':'BEGIN');
    try{
      const rows=this.db.prepare('SELECT * FROM knowledge WHERE scope IN ('+[...scopes].map(()=>'?').join(',')+
        ') ORDER BY updated DESC,id LIMIT 501').all(...scopes);
      requireValue(rows.length<=500,'Narrow the selection');
      const items=rows.map(parse);
      const now=(this.options.clock??Date.now)();
      const active=(v:Item)=>v.state!=='disputed'&&(v.body.expiresAt===undefined||v.body.expiresAt>now);
      const selectedItems=new Map(items.map(v=>[v.ref.id,v]));
      const parts=(v:Item)=>components(v,scopes,id=>selectedItems.get(id),now);
      const list=items.filter(v=>active(v)&&(v.body.workflow||parts(v)));
      if(!target){
        const workflows=list.map(v=>({ref:v.ref,state:v.state,goal:v.body.text,
          ...(v.body.kind==='procedure'?{procedure:true}:{})}));
        this.db.exec('COMMIT');return {workflows};
      }
      const item=list.find(v=>isDeepStrictEqual(v.ref,target));
      requireValue(item,'Stale or unavailable workflow');
      const links=[];
      // Traverse only active, selected records. Stale pins are precisely the
      // references an operator needs to find. Never cross a hidden intermediary.
      const children=new Map<string,Item[]>();
      for(const v of items.filter(active)){
        if(v.body.kind==='procedure'&&v.body.parents.some(p=>!selectedItems.has(p.id)))continue;
        for(const parent of v.body.parents){
          const group=children.get(parent.id)??[];
          group.push(v);children.set(parent.id,group);
        }
      }
      const affected=new Map([[target.id,item]]);
      for(const id of affected.keys())for(const v of children.get(id)??[])affected.set(v.ref.id,v);
      // A decision may depend on both the workflow and another affected
      // decision. Wait for every visible parent before listing it once.
      const pending=new Map<string,number>();
      for(const [id,v] of affected)pending.set(id,v.body.parents.filter(p=>affected.has(p.id)).length);
      const ready=[item];
      for(const parent of ready){
        for(const child of children.get(parent.ref.id)??[]){
          const remaining=pending.get(child.ref.id)!-1;
          pending.set(child.ref.id,remaining);
          if(remaining===0)ready.push(child);
        }
      }
      requireValue(ready.length===affected.size,'Invalid dependency cycle');
      const history=this.db.prepare('SELECT action FROM changes WHERE id=? AND revision=?');
      const repairDraft=(v:Item)=>v.state==='draft'&&history.get(v.ref.id,v.ref.revision)?.action==='repair';
      for(const v of ready.slice(1)){
        const parents=v.body.parents.filter(p=>affected.has(p.id)).map(p=>({
          ref:affected.get(p.id)!.ref,pinned:p.revision
        }));
        const direct=parents.find(p=>p.ref.id===target.id);
        links.push({ref:v.ref,state:v.state,pinned:direct?.pinned,kind:v.body.kind,parents,repairDraft:repairDraft(v)});
      }
      const workflow=item.body.workflow;
      const review={ref:item.ref,state:item.state,goal:item.body.text,
        paths:workflow?.paths,changes:workflow?.changes,
        components:workflow?undefined:parts(item)!.map(({ref,workflow:{goal,paths}})=>({ref,goal,paths})),
        links,scopes:[...scopes],
        expiresAt:item.body.expiresAt,executable:false};
      const digest=createHash('sha256').update(JSON.stringify(review)).digest('hex');
      if(repair){
        const selected=reference(repair.decision);
        const child=affected.get(selected.id);
        requireValue(item.state==='confirmed'&&repair.preview===digest&&child&&
          isDeepStrictEqual(child.ref,selected)&&child.body.kind==='decision','Review changed');
        const staged=repairDraft(child);
        requireValue(child.state==='confirmed'||staged,'Only confirmed decisions or repair drafts');
        // Never rebase unrelated pins. Require full visibility and check every
        // parent against its own evidence, including ancestors outside the chain.
        const visible=new Map(items.map(v=>[v.ref.id,v]));
        const parents=child.body.parents.map(pin=>{
          const v=visible.get(pin.id);
          requireValue(v?.state==='confirmed'&&(pin.revision===v.ref.revision||affected.has(pin.id)),
            'Review other dependencies first');
          return {ref:v.ref,pinned:pin.revision};
        });
        const updated=parents.map(({ref})=>({id:ref.id,revision:ref.revision}));
        const candidate={...child,body:{...child.body,parents:updated}};
        const verify=verifier(id=>visible.get(id),now);
        requireValue(verify.check(candidate,scopes)==='current','Check parent decisions first');
        const changed=parents.some(p=>p.pinned!==p.ref.revision);
        requireValue(changed||staged,'No repair needed');
        const proposal={decision:selected,parents,mode:changed?'stage':'approve',
          expiresAt:child.body.expiresAt,...(!changed?{text:child.body.text}:{}),executable:false};
        const token=createHash('sha256').update(JSON.stringify({digest,proposal})).digest('hex');
        if(!write){
          requireValue(repair.mode==='preview','Preview required');
          this.db.exec('COMMIT');return {proposal,token};
        }
        requireValue(repair.mode===proposal.mode&&confirmation===token,'Repair changed');
        const result=changed?this.command('correct',{op:'correct',ref:selected,kind:'decision',
          text:child.body.text,parents:parents.map(p=>p.ref),scopes:[...scopes]},true):
          this.command('confirm',{op:'confirm',ref:selected,scopes:[...scopes]});
        this.db.exec('COMMIT');return result;
      }
      if(write){
        requireValue(item.state==='draft'&&confirmation===digest,'Review changed');
        this.command('confirm',{op:'confirm',ref:target,scopes:[...scopes]});
        this.db.exec('COMMIT');return {confirmed:true};
      }
      this.db.exec('COMMIT');return {review,digest};
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  // One transaction, one live grant per owner. Never confirm a sibling draft
  // or leave a prefix of the selection behind if another source is stale.
  draftFindings(requests:readonly {project:string,grant:unknown}[]){
    requireValue(!this.options.readOnly,'Read-only memory');
    requireValue(requests.length>0&&requests.length<=5&&new Set(requests.map(x=>x.project)).size===requests.length,
      'Choose one to five distinct projects');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const drafts=requests.map(({project,grant})=>{
        const result=this.command('draft-finding',{op:'draft-finding',project,grant});
        requireValue('ref' in result&&result.ref&&result.state==='draft','Expected a draft');
        return {ref:result.ref,state:'draft' as const,automaticAction:false as const};
      });
      for(const {project,grant} of requests){
        const d=readDeclaration(grant,project);
        requireValue(currentDeclaration(d,'project:'+project,'observation',describe(d)),'Research changed');
      }
      this.db.exec('COMMIT');
      return drafts;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  execute(input:unknown){
    object(input,['op','scope','id','ref','kind','text','source','parents','expiresAt','scopes','query','goal','task','project','grant','examples','prior','answer','answers']);
    const op=input.op;
    requireValue(typeof op==='string','Specify an operation');
    const read=['search','graph','inspect','pin','recall-workflow','recall-procedure'].includes(op);
    requireValue(read||!this.options.readOnly,'Read-only memory');
    this.db.exec(read?'BEGIN':'BEGIN IMMEDIATE');
    try{
      const result=this.command(op,input);
      this.db.exec('COMMIT');
      return {...result,automaticAction:false as const};
    }catch(err){this.db.exec('ROLLBACK');throw err;}
  }
  private command(op:string,input:Data,repair=false){
    const now=(this.options.clock??Date.now)();
    requireValue(Number.isSafeInteger(now)&&now>=0,'Invalid clock');
    const get=this.db.prepare('SELECT * FROM knowledge WHERE id=? AND scope=?');
    const lookup:Lookup=(id,scopes)=>{
      for(const owner of scopes){
        const row=get.get(id,owner);
        if(row)return parse(row);
      }
    };
    const {pin,check}=verifier(lookup,now);
    if(op==='pin'){
      object(input,['op','goal','task']);
      return {source:pin(name(input.goal),name(input.task))};
    }
    if(op==='search'||op==='graph'){
      object(input,op==='graph'?['op','scopes']:['op','scopes','query']);
      const scopes=select(input.scopes);
      const query=input.query===undefined?'':input.query;
      requireValue(typeof query==='string'&&query.length<=256,'Use a short query');
      const terms=query.normalize('NFKC').toLowerCase().trim().split(/\s+/);
      const selected=this.db.prepare('SELECT * FROM knowledge WHERE scope IN ('+[...scopes].map(()=>'?').join(',')+') ORDER BY updated DESC,id');
      const available=[],withheld=[];
      let truncated=false;
      for(const row of selected.iterate(...scopes)){
        const entry=parse(row);
        const reason=entry.state==='confirmed'?check(entry,scopes):entry.state;
        // Withheld metadata is independent of the query. Stale text cannot be probed by keyword.
        if(reason!=='current'){
          if(withheld.length<100)withheld.push({ref:entry.ref,reason});else truncated=true;
          continue;
        }
        const text=entry.body.text.normalize('NFKC').toLowerCase();
        if(!terms.every(term=>text.includes(term)))continue;
        if(op==='graph')requireValue(available.length<500,'Choose narrower scopes to stay within 500 graph items');
        else if(available.length>=100){truncated=true;break;}
        if(entry.body.workflow){
          const {workflow,...summary}=entry.body;
          available.push({...entry,body:summary});
        }else available.push(entry);
      }
      if(op==='graph')return graphOf(available);
      return {available,withheld,truncated};
    }
    if(op==='recall-procedure'){
      object(input,['op','ref','scopes','answers']);
      const target=reference(input.ref),scopes=select(input.scopes,target.scope);
      const entry=lookup(target.id,new Set([target.scope]));
      const unavailable='No current confirmed procedure in the selected scopes';
      requireValue(entry?.state==='confirmed'&&target.revision===entry.ref.revision&&
        check(entry,scopes)==='current',unavailable);
      const parts=components(entry,scopes,lookup,now);
      requireValue(parts,unavailable);
      const answers=input.answers===undefined?{}:input.answers;
      object(answers,parts.filter(p=>'question' in p.workflow.paths).map(p=>p.ref.id));
      const base={goal:entry.body.text,executable:false,approvedForExecution:false};
      const phases=[];
      for(const {ref,workflow} of parts){
        const advice=guidance(workflow,answers[ref.id]);
        if(!('steps' in advice))return {ref:target,procedure:{...base,state:'ask' as const,component:ref,question:advice.question}};
        phases.push({ref,advice});
      }
      return {ref:target,procedure:{...base,state:'review' as const,phases}};
    }
    if(op==='recall-workflow'){
      object(input,['op','ref','scopes','answer']);
      const target=reference(input.ref),scopes=select(input.scopes,target.scope);
      const entry=lookup(target.id,new Set([target.scope]));
      const unavailable='No current confirmed workflow in the selected scopes';
      requireValue(entry&&entry.ref.revision===target.revision&&entry.state==='confirmed'&&
        check(entry,scopes)==='current',unavailable);
      let source=entry;
      if(!entry.body.workflow){
        requireValue(entry.ref.scope.startsWith('project:')&&entry.body.kind==='decision'&&
          entry.body.parents.length===1,unavailable);
        const parent=lookup(entry.body.parents[0].id,scopes);
        requireValue(parent,unavailable);
        source=parent;
      }
      requireValue(source.body.workflow,unavailable);
      return {ref:entry.ref,owner:source.ref,advice:guidance(source.body.workflow,input.answer)};
    }
    if(op==='inspect'){
      object(input,['op','scope','id','scopes']);
      const owner=scope(input.scope),scopes=select(input.scopes,owner);
      const entry=lookup(identifier(input.id),new Set([owner]));
      requireValue(entry,'Unknown memory in this scope');
      const history=this.db.prepare('SELECT revision,action,at FROM changes WHERE id=? ORDER BY revision').all(entry.ref.id);
      const status=entry.state==='disputed'?'disputed':check(entry,scopes);
      const {workflow,...rest}=entry.body;
      const parts=status==='current'?components(entry,scopes,lookup,now):undefined;
      const body=workflow?{...rest,workflow:{goal:workflow.goal,paths:workflow.paths,executable:false}}:
        parts?{...rest,components:parts.map(({ref,workflow:{goal}})=>({ref,goal})),executable:false}:entry.body;
      return {ref:entry.ref,state:entry.state,updated:entry.updated,history,status,
        ...(status==='current'?{body}:{})};
    }
    // Read the live grant inside the write transaction. A serialized report or a
    // caller-supplied scope, narrative or extra permission cannot become a pin.
    let research:Declaration|undefined;
    if(op==='draft-finding'){
      object(input,['op','project','grant']);
      research=readDeclaration(input.grant,name(input.project));
      op='draft';
      input={op,scope:'project:'+research.project,kind:'observation',text:describe(research)};
    }
    const teaching=op==='draft-workflow'||op==='correct-workflow';
    const procedure=op==='draft-procedure'||op==='correct-procedure';
    if(teaching||procedure)op=op.startsWith('draft-')?'draft':'correct';
    requireValue(['draft','correct','confirm','dispute','forget'].includes(op),'Unknown memory operation');
    const target=op==='draft'?undefined:reference(input.ref);
    const previous=target?lookup(target.id,new Set([target.scope])):undefined;
    if(target)requireValue(previous&&previous.ref.revision===target.revision,'Stale or unknown memory reference');
    if(op==='forget'){
      object(input,['op','ref']);
      this.db.prepare('DELETE FROM knowledge WHERE id=?').run(target!.id);
      return {forgotten:true};
    }
    const owner=target?.scope??scope(input.scope);
    const scopes=select(input.scopes,owner);
    const ref={id:target?.id??randomBytes(16).toString('hex'),scope:owner,revision:(target?.revision??0)+1};
    let entry:Item;
    if(teaching){
      object(input,['op',target?'ref':'scope','examples','prior','expiresAt']);
      requireValue(owner.startsWith('project:')&&(!previous||previous.body.workflow),'Expected a project workflow');
      const expiresAt=input.expiresAt??previous?.body.expiresAt;
      if(expiresAt!==undefined)requireValue(typeof expiresAt==='number'&&Number.isSafeInteger(expiresAt)&&expiresAt>now,'Choose a future expiration in milliseconds');
      const workflow=teach(input.examples,input.prior,previous?.body.workflow);
      if(previous?.body.workflow)workflow.changes=changes(previous.body.workflow,workflow,previous.ref.revision);
      entry={ref,state:'draft',body:{kind:'workflow',text:workflow.goal,workflow,parents:[],
        ...(expiresAt?{expiresAt}:{})},updated:now};
    }else if(op==='draft'||op==='correct'){
      requireValue(!previous?.body.workflow,'Use correct-workflow with fresh evidence');
      requireValue(!previous?.body.research,'Dispute the old declaration and draft a new verified finding');
      const fields=['op',op==='draft'?'scope':'ref','text','parents','scopes','expiresAt'];
      object(input,procedure?fields:[...fields,'kind','source']);
      if(previous)requireValue(procedure===(previous.body.kind==='procedure'),'Use the matching correction command');
      if(procedure)requireValue([...scopes].every(s=>s.startsWith('project:'))&&
        Array.isArray(input.parents)&&input.parents.length>=2&&input.parents.length<=8,
        'Choose two to eight confirmed workflows in project scopes');
      const {text}=input;
      const kind=procedure?'procedure':input.kind;
      requireValue(typeof text==='string'&&text.trim()&&text.length<=2048&&!/[\x00-\x1f\x7f]/.test(text),'Enter one short line of text');
      requireValue(typeof kind==='string'&&(procedure||['observation','inference','preference','decision','validation'].includes(kind)),'Unknown knowledge kind');
      const expiresAt=input.expiresAt??previous?.body.expiresAt;
      if(expiresAt!==undefined)requireValue(typeof expiresAt==='number'&&Number.isSafeInteger(expiresAt)&&expiresAt>now,'Choose a future expiration in milliseconds');
      const source=input.source??previous?.body.source;
      if(source!==undefined){
        object(source,['goal','task','project','event','at','inputs','sha','origin']);
        const proof=pin(name(source.goal),name(source.task));
        requireValue(isDeepStrictEqual(source,proof),'Source pin does not match current evidence');
        requireValue(!owner.startsWith('project:')||owner==='project:'+proof.project,'Use the evidence owner scope or an explicit cross-project link');
      }else requireValue(kind!=='validation','A validation needs current goal evidence');
      let parents=previous?.body.parents??[];
      if(input.parents!==undefined){
        requireValue(Array.isArray(input.parents)&&input.parents.length<=16,'Choose up to 16 confirmed dependencies');
        parents=input.parents.map(value=>{
          const parent=reference(value);
          requireValue(scopes.has(parent.scope)&&parent.id!==ref.id&&lookup(parent.id,new Set([parent.scope])),'Invalid parent scope or reference');
          return {id:parent.id,revision:parent.revision};
        });
        requireValue(new Set(parents.map(p=>p.id)).size===parents.length,'Duplicate parent');
      }
      const body:Body={kind,text:text.trim(),parents,...(source?{source:source as Pin}:{}),
        ...(research?{research}:{}),...(expiresAt?{expiresAt}:{})};
      entry={ref,state:'draft',body,updated:now};
      if(procedure)requireValue(components(entry,scopes,lookup,now),'Select current confirmed workflows');
    }else{
      object(input,['op','ref','scopes']);
      requireValue(previous&&(op==='confirm'?previous.state==='draft':previous.state!=='disputed'),'Invalid memory transition');
      entry={...previous,ref,state:op==='confirm'?'confirmed':'disputed',updated:now};
    }
    if(op!=='dispute')requireValue(check(entry,scopes)==='current','Unavailable evidence or dependency. Inspect and refresh before continuing.');
    if(previous)this.db.prepare('UPDATE knowledge SET revision=?,state=?,updated=?,body=? WHERE id=?')
      .run(ref.revision,entry.state,now,JSON.stringify(entry.body),ref.id);
    else this.db.prepare('INSERT INTO knowledge VALUES(?,?,?,?,?,?)')
      .run(ref.id,owner,ref.revision,entry.state,now,JSON.stringify(entry.body));
    this.db.prepare('INSERT INTO changes VALUES(?,?,?,?)').run(ref.id,ref.revision,repair?'repair':op,now);
    return {ref,state:entry.state};
  }
}
