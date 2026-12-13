// Replay one selected goal without opening a writable Director connection.
import type {Director} from '../projects/pi-director/director.mts';

type View=ReturnType<Director['status']>;
type Row={seq:number;summary:View};
type Decision={seq:number;reason:string;tasks:string[]};
export function decide(s:View){
  const tasks=s.tasks.filter(t=>['blocked','uncertain'].includes(t.stage)).map(t=>t.id);
  if(['lease-expired','reconcile'].includes(s.state))return 'settlement';
  if(s.lease)return null;
  if(s.state==='budget-exhausted')return 'budget';
  if(s.state==='needs-approval')return tasks.length?'inspect':'approval';
  if(s.state==='blocked')return 'inspect';
  return null;
}
export function replay(rows:Iterable<Row>){
  let events=0,previous='',baseline=0,firstGap:number|null=null;
  const decisions:Decision[]=[];
  const gaps:{seq:number;task:string}[]=[];
  let open=new Set<string>();
  for(const {seq,summary:s} of rows){
    if(seq!==events+1||s.seq!==seq)throw Error('Incomplete event history');
    events++;
    const tasks=s.tasks.filter(t=>['blocked','uncertain'].includes(t.stage)).map(t=>t.id);
    for(const task of tasks)if(!open.has(task))gaps.push({seq,task});
    open=new Set(tasks);
    if(tasks.length && firstGap===null)firstGap=seq;
    if(!tasks.length)firstGap=null;
    const reason=decide(s);
    if(reason||tasks.length||s.state==='stopping')baseline++;
    const key=reason?JSON.stringify([reason,tasks,s.revision]):'';
    if(reason && key!==previous)decisions.push({seq,reason,tasks});
    previous=key;
  }
  if(!events)throw Error('Unknown or empty goal');
  return {events,baseline,decisions,gaps,firstOpenGap:firstGap};
}

export function score(events:number,predicted:number[],labels:unknown){
  if(!Array.isArray(labels)||!labels.every(n=>Number.isSafeInteger(n)&&n>=1&&n<=events)
    ||new Set(labels).size!==labels.length)throw Error('Expected distinct event numbers in range');
  return {matched:predicted.filter(n=>labels.includes(n)),unnecessary:predicted.filter(n=>!labels.includes(n)),
    missed:labels.filter(n=>!predicted.includes(n))};
}
