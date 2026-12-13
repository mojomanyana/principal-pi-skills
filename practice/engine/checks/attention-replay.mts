// Paired, read-only comparison. The candidate cannot see the labels or future events.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {basename} from 'node:path';
import {assess,validView,type View} from './attention.mts';
import {replay,score} from './shadow.mts';

type Row={seq:number,at:number,summary:View};
type Proposal={seq:number,code:string,tasks:string[]};
const maxEvents=10000;
export const policy='early-gap-v1';

export function compareAdvice(rows:Row[],labels?:unknown){
  if(!rows.length||rows.length>maxEvents)throw Error('Expected 1 to 10000 events');
  const decisions:Proposal[]=[];
  let last='',first:Row|undefined;
  for(const [i,row] of rows.entries()){
    const s=row.summary;
    if(!validView(s)||s.id!==rows[0].summary.id||row.seq!==i+1||row.seq!==s.seq||
       !Number.isSafeInteger(row.at)||row.at<0||i>0&&row.at<rows[i-1].at)
      throw Error('Inconsistent history or clock');
    const event=assess(s,row.at,row.at);
    if(!first&&s.tasks.some(t=>['blocked','uncertain'].includes(t.stage)))first=row;
    // Clock-only watches and capacity estimates are not scored as intervention requests.
    if(!event||event.level==='watch'){last='';continue;}
    const gap=event.code==='gap'||event.code==='blocked';
    // Keep one open request while work proceeds. Update the card with new gaps.
    // At settlement, ask again only if the set of affected tasks changed.
    const key=gap?'gaps/'+event.tasks.join(','):JSON.stringify([event.code,s.revision,event.tasks]);
    if(key!==last&&!(event.code==='gap'&&last.startsWith('gaps/'))){
      decisions.push({seq:row.seq,code:event.code,tasks:event.tasks});
      last=key;
    }
  }
  const previous=replay(rows);
  const summarize=(proposals:{seq:number,tasks:string[]}[])=>{
    const predicted=proposals.map(d=>d.seq);
    const gap=first;
    const signal=gap?proposals.find(d=>d.seq>=gap.seq&&d.tasks.some(id=>
      gap.summary.tasks.some(t=>t.id===id&&['blocked','uncertain'].includes(t.stage)))):undefined;
    const delay=gap?{opened:gap.seq,flagged:signal?.seq??null,events:signal?signal.seq-gap.seq:null,
      ms:signal?rows[signal.seq-1].at-gap.at:null}:null;
    return {predicted,delay,evaluation:labels===undefined?null:score(rows.length,predicted,labels)};
  };
  return {policy,events:rows.length,grouped:summarize(previous.decisions),candidate:summarize(decisions),
    decisions,automaticAction:false};
}

export function readTimeline(file:string,id:string){
  if(!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id))throw Error('Invalid goal ID');
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const rows:Row[]=[];
    db.exec('BEGIN');
    const head=db.prepare('SELECT body FROM goals WHERE id=?').get(id);
    if(!head)throw Error('Unknown goal');
    const state=JSON.parse(String(head.body));
    if(state.id!==id||!Number.isSafeInteger(state.seq)||state.seq<1||state.seq>maxEvents)throw Error('Invalid goal history');
    for(const r of db.prepare('SELECT seq,at,body FROM events WHERE id=? ORDER BY seq LIMIT 10001').iterate(id)){
      const summary:View=JSON.parse(String(r.body));
      if(summary.id!==id)throw Error('Wrong goal');
      rows.push({seq:Number(r.seq),at:Number(r.at),summary});
    }
    if(rows.length!==state.seq)throw Error('Incomplete history');
    return rows;
  }finally{db.close();}
}

// A saved review belongs to one exact timeline. Equal IDs and lengths can recur
// in unrelated queues. A raw array is an explicit one-off set of operator labels.
export function timelineKey(source:'queue'|'review',rows:Row[]){
  const digest=createHash('sha256').update(source);
  for(const row of rows)digest.update('\n'+JSON.stringify([row.seq,row.at,row.summary]));
  return digest.digest('hex');
}
export function savedLabels(file:string,rows:Row[],data:unknown){
  if(Array.isArray(data))return data;
  const source=basename(file)==='queue.sqlite'?'queue':basename(file)==='goals.sqlite'?'review':null;
  const record=data as Record<string,unknown>;
  if(!source||!record||record.version!==2||record.id!==rows[0]?.summary.id||record.seq!==rows.length||
     record.source!==source||record.timeline!==timelineKey(source,rows)||!Array.isArray(record.labels))
    throw Error('Feedback does not match this timeline. Supply explicitly reviewed event numbers.');
  return record.labels;
}
