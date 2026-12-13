// Local, opt-in shadow registry. Never open a Director ledger for writes.
import {closeSync,openSync,lstatSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {basename} from 'node:path';
import {check,enabled,hash,isCurrent,preview,propose,type Dataset,type Proposal,type Rows} from './policy.mts';

const marker=0x53484457;
const format='principal-shadow-v1';
const digest=(id:string)=>/^[0-9a-f]{64}$/.test(id);
type Event={revision:number;action:'activate'|'rollback';proposal:string;at:number;previous:string};
type Snapshot={revision:number;windowMs:number;active:string|null;current:boolean;chain:string};

export class Registry{
  #db:DatabaseSync;
  #writable:boolean;
  constructor(path:string,mode:'propose'|'change'|'read'){
    check(!['queue.sqlite','goals.sqlite','presence.sqlite'].includes(basename(path).toLowerCase()),'Choose a dedicated shadow registry');
    const create=mode==='propose'&&!lstatSync(path,{throwIfNoEntry:false});
    if(create)closeSync(openSync(path,'wx',0o600));
    check(lstatSync(path).isFile(),'Expected a local shadow database');
    this.#writable=mode!=='read';
    this.#db=new DatabaseSync(path,{readOnly:!this.#writable});
    try{
      this.#db.exec('PRAGMA busy_timeout=3000');
      if(create)this.#db.exec('BEGIN IMMEDIATE; PRAGMA application_id='+marker+';'+
        'CREATE TABLE proposals(id TEXT PRIMARY KEY,body TEXT NOT NULL);'+
        'CREATE TABLE revisions(rev INTEGER PRIMARY KEY,body TEXT NOT NULL,sha TEXT NOT NULL);'+
        'CREATE TABLE head(rev INTEGER NOT NULL,sha TEXT NOT NULL);'+
        "INSERT INTO head VALUES (0,'"+hash(format)+"'); COMMIT");
      check(this.#db.prepare('PRAGMA application_id').get()?.application_id===marker,'Choose a dedicated shadow registry');
    }catch(error){this.close();throw error;}
  }
  close(){this.#db.close();}
  #write<T>(fn:()=>T){
    check(this.#writable,'Read-only registry');
    this.#db.exec('BEGIN IMMEDIATE');
    try{const result=fn();this.#db.exec('COMMIT');return result;}
    catch(e){this.#db.exec('ROLLBACK');throw e;}
  }
  show(id:string):Proposal{
    check(digest(id),'Use the complete proposal digest');
    const row=this.#db.prepare('SELECT body FROM proposals WHERE id=?').get(id);
    check(row&&typeof row.body==='string'&&hash(row.body)===id,'Missing or changed proposal');
    const report=JSON.parse(row.body) as Proposal['report'];
    check(report.format===1&&report.mode==='shadow'&&report.automaticAction===false&&enabled(report.windowMs),'Invalid proposal');
    return {id,report};
  }
  status(){
    const stack:Proposal[]=[],history:Event[]=[];
    let chain=hash(format),headRevision=-1,headDigest='';
    const query='SELECT r.*,h.rev AS headRev,h.sha AS headDigest FROM head h LEFT JOIN revisions r ON true ORDER BY r.rev';
    for(const row of this.#db.prepare(query).iterate()){
      headRevision=Number(row.headRev);headDigest=String(row.headDigest);
      if(row.rev===null)continue;
      const body=String(row.body),change=JSON.parse(body) as Event;
      const active=stack.at(-1);
      check(hash(body)===row.sha&&change.previous===chain&&change.revision===row.rev&&
        change.revision===history.length+1,'Broken revision chain');
      if(change.action==='activate'){
        const next=this.show(change.proposal);
        check(next.report.eligibleForShadow===true&&next.report.revision===history.length&&
          next.report.currentMs===(active?.report.windowMs??0),'Invalid activation history');
        stack.push(next);
      }else{
        check(change.action==='rollback'&&active&&active.id===change.proposal,'Invalid rollback history');
        stack.pop();
      }
      history.push(change);chain=String(row.sha);
    }
    check(headRevision===history.length&&headDigest===chain,'Truncated revision chain');
    const active=stack.at(-1);
    const state:Snapshot={revision:history.length,windowMs:active?.report.windowMs??0,active:active?.id??null,
      current:!active||isCurrent(active),chain};
    return {...state,mode:'shadow',automaticAction:false,history};
  }
  draft(data:Dataset){
    return this.#write(()=>{
      const state=this.status();
      check(state.current,'The evaluator changed. Roll back the old policy first.');
      const next=propose(data,state.revision,state.windowMs);
      this.#db.prepare('INSERT OR IGNORE INTO proposals VALUES (?,?)').run(next.id,JSON.stringify(next.report));
      return this.show(next.id);
    });
  }
  #append(state:Snapshot,action:Event['action'],proposal:string){
    const revision=state.revision+1;
    const body=JSON.stringify({revision,action,proposal,at:Date.now(),previous:state.chain});
    this.#db.prepare('INSERT INTO revisions VALUES (?,?,?)').run(revision,body,hash(body));
    this.#db.prepare('UPDATE head SET rev=?,sha=?').run(revision,hash(body));
    return this.status();
  }
  activate(id:string,data:Dataset,confirmation:string){
    check(confirmation==='--confirm-shadow','Explicit operator confirmation required');
    return this.#write(()=>{
      const state=this.status(),proposal=this.show(id);
      check(state.current&&proposal.report.revision===state.revision,'Stale proposal. Review a new draft.');
      check(proposal.report.eligibleForShadow,'Candidate held by evaluation');
      check(propose(data,state.revision,state.windowMs).id===id,'Evidence or implementation changed');
      return this.#append(state,'activate',id);
    });
  }
  rollback(revision:number,confirmation:string){
    check(confirmation==='--confirm-rollback','Explicit operator confirmation required');
    return this.#write(()=>{
      const state=this.status();
      check(state.active&&revision===state.revision,'No matching active revision');
      return this.#append(state,'rollback',state.active);
    });
  }
  preview(rows:Rows){
    const state=this.status();
    check(state.current,'The evaluator changed. Roll back the old policy first.');
    return {revision:state.revision,active:state.active,...preview(rows,state.windowMs)};
  }
}
