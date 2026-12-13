// Link a completed simulation to a review plan without copying the case or
// granting a queue approval. Only the existing lab reader can verify a new pin.
import {createHash} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {isDeepStrictEqual} from 'node:util';
import {sequence} from '../../pi-computer/sequence.mts';
import {PlanSnapshot,planMemory,type PlanMemory} from '../knowledge/store.mts';

type Result={id:string;head:string;outcome:'blocked'|'clear'};
export type RunPin=Result & {seal:string};
function check(value:unknown):asserts value{
  if(!value)throw Error('Review the completed lab run, outcome, checkpoint and selected projects');
}
function result(value:unknown):Result{
  check(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype&&
    Object.keys(value).length===3&&'id' in value&&'head' in value&&'outcome' in value);
  const {id,head,outcome}=value;
  check(typeof id==='string'&&/^[0-9a-f]{32}$/.test(id)&&typeof head==='string'&&
    /^[0-9a-f]{64}$/.test(head)&&(outcome==='blocked'||outcome==='clear'));
  return {id,head,outcome};
}

// Keep a single read transaction per planner operation. Check the exact bytes
// verified by the lab replay at creation, including the evidence group.
export class PlanningSnapshot extends PlanSnapshot{
  private folder:string;
  private runs?:DatabaseSync;
  constructor(folder:string,now:number){super(folder,now);this.folder=folder;}
  override close(){try{this.runs?.close();}finally{super.close();}}
  private record(ref:Result){
    if(!this.runs){
      const file=join(this.folder,'knowledge.sqlite'),stat=lstatSync(file);
      check(stat.isFile()&&stat.nlink===1);
      this.runs=new DatabaseSync(file,{readOnly:true});
      this.runs.exec('PRAGMA busy_timeout=500; BEGIN');
    }
    const row=this.runs.prepare('SELECT id,scope_hash,seq,head,finished,body FROM lab_runs WHERE id=? AND finished=1 AND head=?')
      .get(ref.id,ref.head);
    check(row&&typeof row.body==='string'&&row.body.length<131072);
    const seal=createHash('sha256').update(JSON.stringify([ref.id,ref.head,ref.outcome,row.scope_hash,row.seq,row.finished,row.body])).digest('hex');
    return {body:row.body,seal};
  }
  current(pin:RunPin){
    const {seal,...requested}=pin;
    return this.record(result(requested)).seal===seal;
  }
  async alternative(input:PlanMemory,previous:RunPin){
    const {scopes,refs}=planMemory(input),[ref,finding]=refs;
    const response=await sequence(this.folder,{op:'inspect',scopes,ref,finding});
    check(response.state==='history');
    // The lab returns completed runs newest first, bound to the exact revisions.
    const selected=response.runs.find(r=>r.complete&&r.id!==previous.id&&
      r.receipts.at(-1)?.output.status===previous.outcome);
    if(!selected)throw Error('Complete a new simulation for the confirmed revision with the original expected outcome.');
    return this.verify(input,{id:selected.id,head:selected.head,outcome:previous.outcome});
  }
  async verify(memory:PlanMemory,selection:unknown){
    const {scopes,refs}=planMemory(memory),[ref,finding]=refs;
    check(refs.length<=2);
    const expected=result(selection);
    const memoryHash=this.fingerprint({scopes,refs});
    const row=this.record(expected);
    const response=await sequence(this.folder,{op:'inspect',scopes,ref,finding,id:expected.id});
    check(response.state==='history'&&response.selected?.complete);
    const {id,receipts,head,complete}=response.selected;
    check(head===expected.head&&receipts.at(-1)?.output.status===expected.outcome&&
      isDeepStrictEqual(JSON.parse(row.body),{id,receipts,head,complete}));
    return {pin:{...expected,seal:row.seal},memoryHash};
  }
}
