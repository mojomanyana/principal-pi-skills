import {join} from 'node:path';
import {lstatSync,readdirSync,readFileSync} from 'node:fs';
import {scenarios} from '../attention-cases.mts';
import {readTimeline,savedLabels} from '../attention-replay.mts';
import {check,shape,hash,type Dataset} from './policy.mts';

export function scripted():Dataset{
  const fit=new Set(['batch-preflight','early-blocker','expired-worker','budget-exhausted']);
  const result:Dataset={source:'scripted',training:[],heldOut:[]};
  for(const {name,rows,labels} of scenarios())(fit.has(name)?result.training:result.heldOut).push({rows,labels});
  return result;
}

// Explicit import only. No weak v1 labels, raw event arrays, unbound labels,
// conflicting annotations or hand-picked subsets of a larger feedback directory.
export function dashboardData(base:string,reviewBase?:string):Dataset{
  const folder=join(base,'feedback');
  check(lstatSync(folder).isDirectory(),'Expected a local feedback directory');
  const files=readdirSync(folder).filter(n=>n.endsWith('.json')).sort();
  check(files.length>0&&files.length<=96,'Need 1–96 verified feedback files');
  const result:Dataset={source:'dashboard',training:[],heldOut:[]};
  const seen=new Map<string,string>();
  for(const name of files){
    const path=join(folder,name),stat=lstatSync(path);
    check(stat.isFile()&&stat.size<=16384,'Invalid feedback file');
    const bytes=readFileSync(path);
    check(hash(bytes)+'.json'===name,'Incorrect feedback digest');
    const record=JSON.parse(bytes.toString('utf8'));
    check(record?.version===2&&typeof record.id==='string'&&
      Number.isSafeInteger(record.seq)&&record.seq>0&&record.seq<=50&&
      (record.source==='queue'||record.source==='review'&&reviewBase),'Use bound v2 feedback and supply any referenced review folder');
    const ledger=record.source==='queue'?join(base,'queue.sqlite'):join(reviewBase!,'goals.sqlite');
    const rows=readTimeline(ledger,record.id);
    const labels=[...savedLabels(ledger,rows,record)].sort((a,b)=>a-b);
    const key=shape(rows);
    const previous=seen.get(key);
    if(previous){
      check(previous===JSON.stringify(labels),'Conflicting labels for indistinguishable histories');
      continue;
    }
    seen.set(key,JSON.stringify(labels));
    const held=parseInt(key.slice(0,2),16)<85;
    (held?result.heldOut:result.training).push({rows,labels});
  }
  return result;
}
