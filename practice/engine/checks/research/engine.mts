import {Worker} from 'node:worker_threads';
import {digest,runtime,verify,type Target,type Gap,type Finding,type Outcome} from './verify.mts';

export type Options={concurrency?:number;budget?:number;timeoutMs?:number;signal?:AbortSignal};
type ReadSource=(project:string)=>string;
export type Grant=ReturnType<Awaited<ReturnType<typeof coordinate>>['grant']>;
// Reports are editable JSON. Only an in-process handoff can authorize a new export.
const grants=new WeakSet<object>();
export function isGrant(value:unknown):value is Grant{
  return !!value&&typeof value==='object'&&grants.has(value);
}
export const maxBytes=65536;
function integer(x:number,min:number,max:number){
  if(!Number.isSafeInteger(x)||x<min||x>max)throw Error('Out-of-range research limit');
  return x;
}
const identifier=(id:string)=>typeof id==='string'&&/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id);

function load(t:Target,read:ReadSource):string|Gap{
  try{
    const text=read(t.project);
    if(typeof text==='string'&&Buffer.byteLength(text)<=maxBytes)
      return digest(text)===t.sha256?text:{project:t.project,reason:'source-changed'};
  }catch{/* Neither absolute paths nor raw errors cross the handoff. */}
  return {project:t.project,reason:'source-unavailable'};
}

// Internal scheduler. The CLI supplies a fixed, trusted map and source reader.
// Reserve an attempt before any I/O, charge failures, never retry silently.
export async function coordinate(plan:Target[],read:ReadSource,options:Options={}){
  if(plan.length!==5||new Set(plan.map(t=>t.project)).size!==5||plan.some(t=>!identifier(t.project)))
    throw Error('Expected five distinct projects');
  const targets=structuredClone(plan);
  const budget=integer(options.budget??5,0,5);
  const concurrency=integer(options.concurrency??3,1,5);
  const timeoutMs=integer(options.timeoutMs??10000,1,60000);
  const {signal}=options;
  let spent=0,live=0,peakWorkers=0,started=0;
  const outcomes:Outcome[]=targets.map(({project})=>({project,reason:'budget'}));

  function job(t:Target,text:string):Promise<Outcome>{
    return new Promise(resolve=>{
      const fail=(reason:Gap['reason']):Gap=>({project:t.project,reason});
      const deadline=performance.now()+timeoutMs;
      let worker:Worker;
      try{
        worker=new Worker(new URL('./specialist.mts',import.meta.url),{
          workerData:{project:t.project,text},execArgv:[],env:{},
          resourceLimits:{maxOldGenerationSizeMb:64,maxYoungGenerationSizeMb:16,stackSizeMb:4}
        });
      }catch{resolve(fail('worker-error'));return;}
      started++;
      live++;
      peakWorkers=Math.max(peakWorkers,live);
      let result:Outcome|undefined;
      function cancel(reason:'timeout'|'aborted'){
        result=fail(reason);
        void worker.terminate();
      }
      const stop=()=>cancel('aborted');
      const timer=setTimeout(()=>cancel('timeout'),Math.max(1,deadline-performance.now()));
      signal?.addEventListener('abort',stop,{once:true});
      worker.once('message',reply=>{
        if(result)return;
        try{result=verify(t,text,reply);}catch{result=fail('claim-rejected');}
      });
      worker.once('error',()=>{result??=fail('worker-error');});
      // Only release a slot once the thread is gone, including on abort.
      worker.once('exit',code=>{
        clearTimeout(timer);signal?.removeEventListener('abort',stop);
        live--;
        if(signal?.aborted)result=fail('aborted');
        else if(performance.now()>=deadline)result=fail('timeout');
        else if(!result||code!==0&&!('reason' in result))result=fail('worker-error');
        resolve(result);
      });
    });
  }
  async function lane(){
    while(spent<budget&&!signal?.aborted){
      const index=spent++,t=targets[index],text=load(t,read);
      if(signal?.aborted){outcomes[index]={project:t.project,reason:'aborted'};break;}
      outcomes[index]=typeof text==='string'?await job(t,text):text;
    }
  }
  await Promise.all(Array.from({length:concurrency},lane));
  const aborted=!!signal?.aborted;
  for(const [i,t] of targets.entries()){
    if(i>=spent&&aborted)outcomes[i]={project:t.project,reason:'aborted'};
    if(!('reason' in outcomes[i])){
      const fresh=load(t,read);
      if(typeof fresh!=='string')outcomes[i]=fresh;
    }
  }
  const projects=outcomes.filter((r):r is Finding=>'facts' in r);
  const gaps=outcomes.filter((r):r is Gap=>'reason' in r);
  const status=aborted?'aborted':gaps.length?'partial':'complete';
  const summary=(key:'node'|'pi')=>({
    satisfies:projects.filter(p=>p.declares[key]==='satisfies').map(p=>p.project),
    unconstrained:projects.filter(p=>p.declares[key]==='unconstrained').map(p=>p.project),
    undeclared:projects.filter(p=>p.declares[key]==='undeclared').map(p=>p.project)
  });
  const report={profile:'pinned-release-manifests-v1',status,runtime:{...runtime},
    budget,spent,concurrency,started,peakWorkers,projects,gaps,
    coverage:{node:summary('node'),pi:summary('pi')},
    scope:'Source declarations only',publish:false as const,modelCalls:0};

  // A short-lived capability to read a verified subset. Its private copy is
  // independent of the caller's editable report. It contains no unrequested facts.
  function grant(recipient:string,scope:string[],ttlMs=60000){
    integer(ttlMs,1,300000);
    if(aborted||!identifier(recipient)||!Array.isArray(scope)||scope.length===0||scope.length>5||
      new Set(scope).size!==scope.length)throw Error('Invalid research grant');
    const selected=scope.map(id=>{
      const finding=projects.find(p=>p.project===id);
      if(!finding)throw Error('Missing verified evidence for requested scope');
      return finding;
    });
    let open=true;
    const until=performance.now()+ttlMs;
    const access=Object.freeze({
      revoke(){open=false;},
      read(requester:string){
        if(!open||requester!==recipient||performance.now()>=until||signal?.aborted)
          throw Error('Research grant unavailable');
        for(const item of selected){
          const t=targets.find(t=>t.project===item.project)!;
          if(typeof load(t,read)!=='string'){open=false;throw Error('Research evidence changed');}
        }
        if(performance.now()>=until||signal?.aborted)throw Error('Research grant unavailable');
        return {status,projects:structuredClone(selected),unresolved:gaps.length,publish:false as const};
      }
    });
    grants.add(access);
    return access;
  }
  return {report:structuredClone(report),grant};
}
