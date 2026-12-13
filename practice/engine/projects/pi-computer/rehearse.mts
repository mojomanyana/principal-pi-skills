// Advisory Bookie labels are compared against a closed set of in-memory lab paths.
// No adapter, script, endpoint, code or command can be supplied by a workflow.
import {Knowledge} from '../pi-director/knowledge/store.mts';
import {paths,simulate,type LabSurface} from './operator.mts';

type Step={action:string;target:string;intent:string};
export function match(steps:Step[]){
  const matches=(['lab','lab-clear','lab-recovery'] as const).map(surface=>{
    const route=paths[surface];
    const i=route.findIndex((s,i)=>s.action!==steps[i]?.action||s.target!==steps[i]?.target||s.intent!==steps[i]?.intent);
    return {surface,matched:i<0?route.length:i,exact:i<0&&steps.length===route.length};
  });
  const selected=matches.filter(m=>m.exact);
  if(selected.length!==1)return {position:Math.max(...matches.map(m=>m.matched))+1};
  return {surface:selected[0].surface,steps};
}

async function verify(surface:LabSurface,steps:Step[]){
  const run=await simulate(surface);
  if(run.markers.length!==steps.length||run.markers.some((s,i)=>s.action!==steps[i].action||
      s.target!==steps[i].target||s.intent!==steps[i].intent))throw Error('Simulation diverged');
  return {scenario:surface==='lab'?'blocked':surface==='lab-clear'?'clear':'recovery',verified:run.markers.length,
    transitions:paths[surface].map(({from,to})=>({from,to}))};
}

export async function rehearse(base:string,input:unknown){
  if(!input||typeof input!=='object'||Array.isArray(input)||!Object.hasOwn(input,'ref'))
    throw Error('Choose one confirmed reference and its scopes');
  const multi='procedure' in input&&input.procedure===true;
  const allowed=multi?['ref','scopes','procedure','answers']:['ref','scopes','answer'];
  if(Object.keys(input).some(k=>!allowed.includes(k)))throw Error('Unknown rehearsal field');
  const {procedure,...request}=input as Record<string,unknown>;
  const common={simulation:true,deviceActions:0,recordedMedia:false,approvedForExecution:false};
  const read=()=>{
    const db=new Knowledge(base,{readOnly:true});
    try{
      const result=db.execute({...request,op:multi?'recall-procedure':'recall-workflow'});
      if('procedure' in result&&result.procedure)return result.procedure;
      if('advice' in result&&result.advice)return result.advice;
      throw Error('No confirmed guidance');
    }finally{db.close();}
  };
  const plan=read();
  if(!('steps' in plan)&&!('phases' in plan))return {...common,state:'ask',question:plan.question,verified:0,
    ...('component' in plan?{component:plan.component}:{})};
  // Check every full route before the first simulation. Each phase starts
  // with a fresh fixture. A label or answer cannot select an adapter.
  const groups='phases' in plan?plan.phases.map(p=>p.advice.steps):[plan.steps];
  const ready=[];
  for(const steps of groups){
    const route=match(steps);
    if(!route.surface)return {...common,state:'unsupported',position:route.position,verified:0,
      ...(multi?{phase:ready.length+1}:{})};
    ready.push(route);
  }
  const phases=[];
  for(const route of ready)phases.push(await verify(route.surface,route.steps));
  if(JSON.stringify(read())!==JSON.stringify(plan))throw Error('Guidance changed during rehearsal');
  if(!multi)return {...common,state:'matched',...phases[0]};
  return {...common,state:'matched',phases,verified:phases.reduce((n,p)=>n+p.verified,0)};
}
