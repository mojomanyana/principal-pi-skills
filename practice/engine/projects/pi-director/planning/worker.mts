import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {jobs,Portfolio,type Job,type Ticket} from './portfolio.mts';
import {fixtureEnvironment} from '../../../checks/supervise.mts';

const cwd=fileURLToPath(new URL('../../../',import.meta.url));
export function accepted(job:Job,text:string){
  return jobs[job].args[0]==='--test' && /\bpass [1-9]\d*\b/.test(text)&&/\bskipped 0\b/.test(text)&&/\bfail 0\b/.test(text);
}
async function execute(board:Portfolio,t:Ticket){
  const env=fixtureEnvironment(process.env);
  const child=spawn(process.execPath,[...jobs[t.task].args],{cwd,env,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});
  const out:Buffer[]=[],err:Buffer[]=[];
  let lost=false,total=0;
  const keep=(dest:Buffer[])=>(b:Buffer)=>{total+=b.length;if(total<=3*1024*1024)dest.push(b);};
  child.stdout.on('data',keep(out));child.stderr.on('data',keep(err));
  const closed=new Promise<number|null>(done=>{
    child.once('error',()=>done(null));child.once('close',code=>done(code));
  });
  // If recording fails, drain this child and leave the reservation uncertain.
  // A missing PID never permits an automatic retry.
  try{if(child.pid!==undefined)board.launched(t,child.pid);else lost=true;}catch{lost=true;}
  const heartbeat=setInterval(()=>{try{board.acknowledge(t);}catch{lost=true;}},250);
  const abort=setTimeout(()=>{lost=true;child.kill();},240000);
  const code=await closed;
  clearInterval(heartbeat);clearTimeout(abort);
  if(lost||code===null)throw Error('Outcome uncertain. Inspect the process and reconcile after lease expiry.');
  const text=Buffer.concat(out).toString('utf8');
  const passed=total<=3*1024*1024&&code===0&&accepted(t.task,text);
  const log=Buffer.concat([...out,...err,Buffer.from('\n'+JSON.stringify({task:t.task,code,passed,bytes:total,units:t.units})+'\n')]);
  return board.settle(t,passed,log);
}

// Independent goals can run together. Each lane claims from a fresh schedule.
// Stop claiming immediately on a signal and wait for any already-started checks.
export async function work(board:Portfolio,options:{one?:boolean;signal?:AbortSignal;until?:number;windowId?:string}={}){
  const rows:{goal:string,task:string,seq:number,state:string,spent:number}[]=[];
  let stop=false;
  async function lane(){
    while(!stop&&!options.signal?.aborted&&(options.until===undefined||Date.now()<options.until)){
      const ticket=board.claim(options.windowId);
      if(!ticket){
        if(!options.until||options.one)return;
        if(options.windowId){
          const w=board.window();
          if(!w||w.id!==options.windowId||w.state!=='open')return;
        }
        await wait(1000);continue;
      }
      const result=await execute(board,ticket);
      rows.push({goal:result.id,task:ticket.task,seq:result.seq,state:result.state,spent:result.spent});
      if(options.one)return;
    }
  }
  const outcomes=await Promise.allSettled(Array.from({length:options.one?1:2},()=>lane().catch(e=>{stop=true;throw e;})));
  for(const o of outcomes)if(o.status==='rejected')throw o.reason;
  return {executed:rows,board:board.board()};
}
