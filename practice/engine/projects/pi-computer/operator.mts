// A session authorizes one fixed transition at a time. No coordinates, command strings,
// credential handling, arbitrary URLs, raw screen content or ambient agent grants.
export type LabSurface='lab'|'lab-clear'|'lab-recovery';
export type Surface=LabSurface;
export type Screen='recovery'|'summary'|'review'|'issues';
export type Action='inspect-copy'|'close-recovery'|'open-review'|'show-issues'|'return-summary'|'close-review';
type Step={action:Action;from:Screen;to:Screen;target:string;intent:string};
export const paths:Readonly<Record<Surface,ReadonlyArray<Readonly<Step>>>>=Object.freeze({
  lab:Object.freeze([
    {action:'open-review',from:'summary',to:'review',target:'Release review',intent:'Inspect the check results'},
    {action:'show-issues',from:'review',to:'issues',target:'Blocked checks',intent:'Find the check that needs attention'},
    {action:'return-summary',from:'issues',to:'summary',target:'Review summary',intent:'Return to the initial overview'}
  ].map(s=>Object.freeze(s as Step))),
  'lab-clear':Object.freeze([
    {action:'open-review',from:'summary',to:'review',target:'Release review',intent:'Inspect the check results'},
    {action:'close-review',from:'review',to:'summary',target:'Review summary',intent:'Return after verifying that all checks passed'}
  ].map(s=>Object.freeze(s as Step))),
  'lab-recovery':Object.freeze([
    {action:'open-review',from:'summary',to:'review',target:'Release review',intent:'Inspect the check results'},
    {action:'show-issues',from:'review',to:'issues',target:'Blocked checks',intent:'Find the check that needs attention'},
    {action:'inspect-copy',from:'issues',to:'recovery',target:'Saved evidence',intent:'Inspect a previous result without clearing the blocker'},
    {action:'close-recovery',from:'recovery',to:'summary',target:'Review summary',intent:'Return with the release still on hold'}
  ].map(s=>Object.freeze(s as Step))),
});
export interface Adapter {
  readonly surface:Surface;
  observe(signal:AbortSignal):Promise<Screen>;
  navigate(action:Action,signal:AbortSignal):Promise<void>;
}
export type Preview=Readonly<Step & {surface:Surface;code:string;expiresAt:number}>;
type Outcome='planned'|'rejected'|'expired'|'changed'|'unavailable'|'dispatched'|'verified'|'uncertain'|'stopped';
export type Entry={step:number;action:Action;at:number;outcome:Outcome};
function nonce(){
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)),b=>b.toString(16).padStart(2,'0')).join('');
}
export class Operator {
  #adapter:Adapter;
  #demoId='demo-'+nonce();
  #surface:Surface;
  #clock:()=>number;
  #abort=new AbortController();
  #events:Entry[]=[];
  #plan?:Preview;
  #busy=false;
  #issued=0;
  #step=0;
  #sent=false;
  #timeoutMs:number;
  constructor(adapter:Adapter,clock:()=>number=Date.now,timeoutMs=15_000){
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60_000)throw Error('Invalid adapter timeout');
    this.#timeoutMs=timeoutMs;
    if(!Object.hasOwn(paths,adapter.surface))throw Error('Unsupported surface');
    this.#adapter=adapter;this.#surface=adapter.surface;this.#clock=clock;
  }
  get surface(){return this.#surface;}
  get demoId(){return this.#demoId;}
  get stopped(){return this.#abort.signal.aborted;}
  get complete(){return this.#step===paths[this.#surface].length;}
  get history(){return this.#events.map(e=>({...e}));}
  #log(outcome:Outcome){
    const step=paths[this.#surface][this.#step];
    if(step)this.#events.push({step:this.#step+1,action:step.action,at:this.#clock(),outcome});
  }
  stop(){
    if(this.stopped||this.complete)return;
    this.#log(this.#sent?'uncertain':'stopped');
    this.#plan=undefined;
    this.#abort.abort();
  }
  #ready(){
    if(this.stopped||this.complete)throw Error('Session closed');
    if(this.#busy)throw Error('Step in progress');
  }
  #check(){
    if(this.stopped||this.#surface!==this.#adapter.surface)throw Error('Session changed');
  }
  // An adapter need not honour cancellation. End our wait on stop or timeout,
  // but never infer that a dispatched operation did not reach the target.
  async #bounded<T>(call:(signal:AbortSignal)=>Promise<T>):Promise<T>{
    this.#check();
    const signal=this.#abort.signal;
    const timer=setTimeout(()=>this.stop(),this.#timeoutMs);
    let cancel!:()=>void;
    try{
      const stopped=new Promise<never>((_,reject)=>{
        cancel=()=>reject(Error('Session stopped'));
        signal.addEventListener('abort',cancel,{once:true});
      });
      return await Promise.race([stopped,Promise.resolve().then(()=>{
        this.#check();return call(signal);
      })]);
    }finally{
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
    }
  }
  async prepare():Promise<Preview>{
    this.#ready();
    if(this.#plan)throw Error('Approve the current plan or stop');
    this.#busy=true;
    try{
      const step=paths[this.#surface][this.#step];
      const observed=await this.#bounded(signal=>this.#adapter.observe(signal));
      this.#check();
      if(observed!==step.from){this.#log('changed');throw Error();}
      this.#issued=this.#clock();
      const plan=Object.freeze({...step,surface:this.#surface,code:nonce(),expiresAt:this.#issued+60_000});
      this.#plan=plan;this.#log('planned');
      return plan;
    }catch{
      if(!this.stopped){this.#log('unavailable');this.stop();}
      throw Error('Cannot verify the expected screen. Session stopped.');
    }finally{this.#busy=false;}
  }
  #fresh(plan:Preview){
    this.#check();
    const at=this.#clock();
    if(at<this.#issued||at>=plan.expiresAt){this.#log('expired');throw Error();}
  }
  async approve(code:string){
    this.#ready();
    const plan=this.#plan;
    if(!plan||plan.code!==code){this.#log('rejected');this.stop();throw Error('Wrong or missing approval. Session stopped.');}
    this.#busy=true;
    this.#plan=undefined;
    try{
      this.#fresh(plan);
      const observed=await this.#bounded(signal=>this.#adapter.observe(signal));
      this.#fresh(plan);
      if(observed!==plan.from){this.#log('changed');throw Error();}
      this.#sent=true;
      this.#log('dispatched');
      await this.#bounded(signal=>this.#adapter.navigate(plan.action,signal));
      this.#check();
      const after=await this.#bounded(signal=>this.#adapter.observe(signal));
      this.#check();
      if(after!==plan.to)throw Error();
      this.#sent=false;
      this.#log('verified');
      this.#step++;
      return plan.to;
    }catch{
      this.stop();
      throw Error(this.#sent?'Outcome uncertain. Inspect the device before any further action.':'Approval invalid or screen changed. Nothing dispatched.');
    }finally{this.#busy=false;}
  }
}

// A demonstration contains only the fixed semantic steps with observed completion times.
export function demonstration(session:Operator){
  if(session.surface!=='lab'&&session.surface!=='lab-clear'&&session.surface!=='lab-recovery')throw Error('Only lab sessions can be exported');
  const route=paths[session.surface];
  const events=session.history;
  const start=events[0]?.at;
  const verified=events.filter(e=>e.outcome==='verified');
  const end=verified.at(-1)?.at;
  if(!session.complete||session.stopped||verified.length!==route.length||!Number.isSafeInteger(start)||
     end===undefined||end-start>7_200_000||events.some((e,i)=>!Number.isSafeInteger(e.at)||i>0&&e.at<events[i-1].at))
    throw Error('A complete verified browser exercise is required');
  const markers=route.map(({action,target,intent},i)=>{
    if(action!==verified[i].action)throw Error('Unexpected transition');
    return {atMs:verified[i].at-start,action,target,intent};
  });
  return {version:1 as const,id:session.demoId,goal:'Inspect a release review and return to the summary',
    durationMs:Math.max(1,end-start),markers};
}
export async function simulate(surface:LabSurface='lab'){
  if(surface!=='lab'&&surface!=='lab-clear'&&surface!=='lab-recovery')throw Error('Unknown exercise');
  let screen:Screen='summary';
  const session=new Operator({surface,observe:async()=>screen,navigate:async action=>{
    const step=paths[surface].find(s=>s.action===action&&s.from===screen);
    if(!step)throw Error('Simulation diverged');
    screen=step.to;
  }});
  // Simulation only. This adapter has no path to the device or a browser.
  while(!session.complete)await session.approve((await session.prepare()).code);
  return demonstration(session);
}
