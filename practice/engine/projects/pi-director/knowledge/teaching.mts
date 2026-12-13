// Bookie stores advisory labels and hashed identity checks, never raw demonstrations.
import {createHash} from 'node:crypto';
import {treeKeys,compareTree,compareExamples,compareBranches,historyOf,parseDemo} from '../../../experiments/teaching/recorder/workflow.mts';

type Group={training:unknown[];validation:unknown};
type Step={action:string;target:string;intent:string};
type Paths={question:string;followUps:Record<string,string>;routes:Record<string,Step[]>}|{steps:Step[]}|{question:string;yes:Step[];no:Step[]};
export type Workflow={goal:string;paths:Paths;changes?:ReturnType<typeof changes>;seen:string[];executable:false};

function exact(data:unknown,keys:string[]){
  if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).length!==keys.length||keys.some(k=>!Object.hasOwn(data,k)))
    throw Error('Provide labelled training and validation examples only');
}
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const identities=(d:{id:string;sha256?:string})=>[digest('id:'+d.id),...(d.sha256?[digest('media:'+d.sha256)]:[])];
const labels=(steps:Step[])=>steps.map(({action,target,intent})=>({action,target,intent}));

export function teach(value:unknown,prior:unknown,old?:Workflow):Workflow{
  const seen=new Set(old?.seen);
  if(prior!==undefined)for(const item of historyOf(prior))for(const key of identities(item))seen.add(key);
  function group(data:unknown){
    exact(data,['training','validation']);
    const {training,validation}=data as Group;
    if(!Array.isArray(training)||training.length<2||training.length>16)throw Error('Need two to sixteen teaching examples');
    const held=parseDemo(validation);
    if(identities({id:held.id,sha256:held.media?.sha256}).some(key=>seen.has(key)))
      throw Error('Use fresh validation examples for every path');
    return [...training,held];
  }
  function compare(){
    if(value&&typeof value==='object'&&Object.hasOwn(value,'question')){
      if(Object.hasOwn(value,'followUps')){
        exact(value,['question','followUps','routes']);
        const {question,followUps,routes}=value as {question:string;followUps:Record<string,string>;routes:Record<string,Group>};
        const keys=treeKeys(followUps);
        exact(routes,keys);
        return compareTree(question,followUps,Object.fromEntries(keys.map(k=>[k,group(routes[k])])));
      }
      exact(value,['question','yes','no']);
      const {question,yes,no}=value as {question:string;yes:Group;no:Group};
      return compareBranches(question,group(yes),group(no));
    }
    const all=group(value);
    return compareExamples(all.slice(0,-1),all.at(-1));
  }
  const result=compare();
  if(result.state!=='review')throw Error('Resolve teaching questions before saving a workflow');
  for(const item of historyOf(result))for(const key of identities(item))seen.add(key);
  if(seen.size>1024)throw Error('Workflow history limit reached');
  const paths:Paths=result.kind==='tree-draft'
    ?{question:result.question,followUps:result.followUps,routes:Object.fromEntries(result.leaves.map(l=>[l.key,labels(l.report.steps)]))}
    :result.kind==='conditional-draft'
    ?{question:result.question,yes:labels(result.yes.steps),no:labels(result.no.steps)}
    :{steps:labels(result.steps)};
  return {goal:result.goal,paths,seen:[...seen],executable:false};
}

export function guidance(workflow:Workflow,answer:unknown){
  const {goal,paths}=workflow;
  const base={goal,executable:false as const,approvedForExecution:false as const};
  if('steps' in paths)return {...base,state:'review',steps:paths.steps};
  if('routes' in paths){
    const answers=Array.isArray(answer)?answer:[answer];
    const [first,second]=answers;
    if(first!=='yes'&&first!=='no')return {...base,state:'ask',question:paths.question};
    const follow=paths.followUps[first];
    if(follow&&second!=='yes'&&second!=='no')return {...base,state:'ask',question:follow};
    if(answers.length!==(follow?2:1))throw Error('Answer only the questions on this path');
    const path=follow?first+'.'+second:first;
    const steps=paths.routes[path];
    if(!steps?.length)throw Error('Unavailable path');
    return {...base,state:'review',path,steps};
  }
  if(answer!=='yes'&&answer!=='no')return {...base,state:'ask',question:paths.question};
  return {...base,state:'review',question:paths.question,answer,steps:paths[answer]};
}

// Compare by position. Persist only field names and positions, never previous text.
export function changes(old:Workflow,next:Workflow,revision:number){
  const fields:string[]=[];
  if(old.goal!==next.goal)fields.push('Goal');
  const before='question' in old.paths?old.paths.question:null;
  const after='question' in next.paths?next.paths.question:null;
  if(before!==after)fields.push('Question');
  const edits:{path:string;step:number;fields:string[]}[]=[];
  for(const side of ['yes','no']){
    const follow=(p:Paths)=>'routes' in p?p.followUps[side]:undefined;
    if(follow(old.paths)!==follow(next.paths))fields.push('Follow-up after '+side);
  }
  for(const path of ['steps','yes','no','yes.yes','yes.no','no.yes','no.no']){
    const get=({paths:p}:Workflow)=>'routes' in p?p.routes[path]??[]:
      'steps' in p?path==='steps'?p.steps:[]:path==='yes'||path==='no'?p[path]:[];
    const a=get(old),b=get(next);
    for(let i=0;i<Math.max(a.length,b.length);i++){
      const diff=!a[i]?['Added']:!b[i]?['Removed']:
        (['action','target','intent'] as const).filter(k=>a[i][k]!==b[i][k]);
      if(diff.length)edits.push({path,step:i+1,fields:diff});
    }
  }
  return {revision,fields,edits};
}
