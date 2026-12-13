// An isolated, synthetic rehearsal. No upstream checkout, production pin,
// configured profile, device or real approval is used here.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {git,init} from '../../../checks/migration/git.mts';
import {preflight,rehearse,verify,type Spec} from '../../../checks/migration/rehearse.mts';
import {coordinate} from '../../../checks/research/engine.mts';
import type {Target} from '../../../checks/research/verify.mts';
import {feedbackProof} from '../../../checks/improve/feedback-proof.mts';
import {simulate} from '../../pi-computer/operator.mts';
import {sequence} from '../../pi-computer/sequence.mts';
import {Knowledge,type Ref} from '../knowledge/store.mts';
import {Portfolio} from './portfolio.mts';
import {work} from './worker.mts';
import {signature} from './inputs.mts';
import {standaloneReceipt} from './readiness.mts';

const sha=(s:string)=>createHash('sha256').update(s).digest('hex');

// Make bare repositories with two commits each and identical tag names.
// The extra four library packages exercise nested trees and dependency order.
function histories(base:string){
  const source=join(base,'sources'),spec:Spec=[],targets:Target[]=[];
  mkdirSync(source);
  for(let i=1;i<=5;i++){
    const id='demo-'+i,repo=init(source,id),manifest='package.json';
    const cmd=(args:string[],input?:string)=>git(base,repo,args,{input});
    const name='example-'+id,version='1.0.0';
    const text=JSON.stringify({name,version,private:true,engines:{node:'>=22.0.0'},
      peerDependencies:{'@earendil-works/pi-coding-agent':'>=1.9.0'}});
    const blob=(content:string)=>cmd(['hash-object','-w','--stdin'],content+'\n');
    const tree=(rows:string)=>cmd(['mktree'],rows);
    const head='100644 blob '+blob(text)+'\tpackage.json\n';
    const first=cmd(['commit-tree',tree(head)],id+' initial\n');
    const artifacts:Spec[number]['artifacts']=[];
    let entries=head;
    if(i<5){
      const dep=name+'-helper';
      const lib=tree('100644 blob '+blob(JSON.stringify({name:dep,version,private:true}))+'\tpackage.json\n');
      entries+='040000 tree '+lib+'\thelper\n';
      artifacts.push({name:dep,version,manifest:'helper/package.json',dependencies:[]});
    }
    artifacts.push({manifest,name,version,dependencies:artifacts.map(a=>a.name)});
    const commit=cmd(['commit-tree',tree(entries),'-p',first],id+' release candidate\n');
    cmd(['update-ref','refs/heads/rehearsal',commit]);
    cmd(['update-ref','refs/tags/v1',commit]);
    const sha256=sha(text);
    spec.push({id,commit,name,version,manifest,sha256,artifacts});
    targets.push({project:id,file:id+'/'+manifest,commit,mappedCommit:commit,name,version,versions:[version],sha256});
  }
  const read=(id:string)=>{
    const project=spec.find(p=>p.id===id);
    assert.ok(project);
    return git(base,join(source,id),['show',project.commit+':'+project.manifest]);
  };
  return {source,spec,targets,read};
}

function migrate(base:string,{source,spec}:ReturnType<typeof histories>){
  const dest=join(base,'stage'),initial=preflight(source,spec);
  assert.ok(initial.ready&&!initial.publish);
  const repo=join(source,spec[0].id),pin=spec[0].commit;
  const earlier=git(base,repo,['rev-parse',pin+'^']);
  git(base,repo,['update-ref','refs/tags/v1',earlier,pin]);
  assert.throws(()=>rehearse(source,dest,initial.lock,spec),/inputs changed/);
  git(base,repo,['update-ref','refs/tags/v1',pin,earlier]);
  const fresh=preflight(source,spec);
  assert.equal(fresh.lock,initial.lock);
  const staged=rehearse(source,dest,fresh.lock,spec);
  const result=verify(dest,fresh.lock,spec);
  assert.deepEqual(result,staged);
  assert.ok(result.verified&&!result.publish);
  const commits=Number(git(base,join(dest,'rehearsal.git'),['rev-list','--count',result.commit]));
  return {projects:result.projects,packages:fresh.projects.flatMap(p=>p.artifacts).length,
    commits,tags:result.tags,changedTagRejected:true};
}

async function research(inputs:ReturnType<typeof histories>){
  const {report,grant}=await coordinate(inputs.targets,inputs.read,{budget:5,concurrency:3});
  assert.equal(report.status,'complete');assert.equal(report.spent,5);
  assert.equal(report.modelCalls,0);assert.equal(report.publish,false);
  const access=grant('reviewer',[inputs.targets[0].project]);
  assert.throws(()=>access.read('other'));
  const handoff=access.read('reviewer');
  assert.equal(handoff.projects.length,1);
  const selected=handoff.projects[0];
  assert.equal(selected.commit,inputs.spec[0].commit);
  access.revoke();assert.throws(()=>access.read('reviewer'));
  return {selected,stats:{manifests:report.projects.length,workers:report.peakWorkers,
    facts:report.projects.reduce((sum,p)=>sum+p.facts.length,0),revoked:true}};
}

async function planAndTeach(base:string,{selected}:Awaited<ReturnType<typeof research>>){
  const scopes=['project:demo-1','project:review'];
  // Reopen the database on every request to avoid testing an in-memory cache.
  function use(input:unknown){
    const book=new Knowledge(base);
    try{return book.execute(input);}finally{book.close();}
  }
  function write(input:unknown):Ref{
    const result=use(input);
    assert.ok('ref' in result&&result.ref);
    return result.ref;
  }
  function recall(selected:string[]){
    const found=use({op:'search',scopes:selected,query:'declaration'});
    assert.ok('available' in found&&Array.isArray(found.available));
    return found.available.length;
  }
  const confirm=(ref:Ref)=>write({op:'confirm',ref,scopes});
  const draft=write({op:'draft',kind:'decision',scope:scopes[0],
    text:'Review the synthetic declaration for '+selected.project+' with '+selected.facts.length+' verified facts.'});
  assert.equal(recall(scopes),0);
  const owner=confirm(draft);
  const decision=confirm(write({op:'draft',kind:'decision',scope:scopes[1],scopes,parents:[owner],
    text:'Require separate review of the declaration before teaching.'}));
  const recalled=recall(scopes);
  assert.equal(recalled,2);assert.equal(recall([scopes[1]]),0);

  async function teach(scope:string,surface:'lab'|'lab-recovery'){
    const examples={training:[await simulate(surface),await simulate(surface)],validation:await simulate(surface)};
    const bad=structuredClone(examples);
    const markers=bad.training[0].markers;
    const uncertain={...markers[markers.length-1],scope:'uncertain'};
    markers.push(uncertain);
    assert.throws(()=>write({op:'draft-workflow',scope,examples:bad}),/Resolve teaching/);
    return confirm(write({op:'draft-workflow',scope,examples}));
  }
  const components=[await teach(scopes[0],'lab'),await teach(scopes[1],'lab-recovery')];
  const ref=confirm(write({op:'draft-procedure',scope:scopes[1],parents:components,scopes,text:'Review a blocked case'}));
  const advance=async(observation:'blocked'|'carry',id?:string)=>{
    const preview=await sequence(base,{op:'preview',observation,scopes,ref,id});
    assert.equal(preview.state,'preview');
    const request={op:'advance',scopes,ref,observation,id:preview.id,seq:preview.seq,
      digest:preview.digest,expires:preview.expires,confirmed:true};
    const saved=await sequence(base,request);
    assert.equal(saved.state,'saved');
    await assert.rejects(sequence(base,request));
    return saved.run;
  };
  const first=await advance('blocked');
  assert.equal(first.complete,false);
  const final=await advance('carry',first.id);
  assert.ok(final.complete&&final.receipts[1].output.inspected);
  assert.deepEqual(final.receipts[0],first.receipts[0]);
  assert.equal(final.receipts[1].output.status,'blocked');

  const calendar={priority:3,notBefore:0,due:Date.now()+86400000,limit:1,reviewLast:false};
  const open=()=>new Portfolio(join(base,'plans'),Date.now,base);
  let board=open();
  try{
    board.create({...calendar,id:'declaration',title:'Review the declaration',steps:['routing'],after:[],
      memory:{scopes,refs:[decision]}});
    await board.createFromRun({...calendar,id:'lesson',title:'Review the simulation',steps:['teaching'],
      after:['declaration'],memory:{scopes,refs:[ref]}},{id:final.id,head:final.head,outcome:'blocked'});
    assert.equal(board.claim(),undefined);
    board.control('declaration',1,'approve');
    const start=await work(board);
    assert.deepEqual(start.executed.map(t=>t.task),['routing']);
    board.close();board=open();
    assert.equal(board.claim(),undefined);
    board.control('lesson',1,'approve');
    const finish=await work(board);
    assert.deepEqual(finish.executed.map(t=>t.task),['teaching']);
    assert.ok(board.board().goals.every(g=>g.spent===1&&g.reason==='review'&&!g.bad.length));
    const old=board.history('lesson');
    use({op:'dispute',ref:owner});
    assert.equal(recall(scopes),0);
    assert.equal(board.inspect('declaration').memory,'review');
    assert.equal(board.inspect('lesson').memory,'upstream');
    assert.equal(board.claim(),undefined);
    assert.deepEqual(board.history('lesson'),old);
    return {
      planning:{jobs:start.executed.length+finish.executed.length,separateApprovals:2,restarts:1,historyPreserved:true},
      memory:{recalled,missingScopeBlocked:true,withdrawalHeld:true},
      computer:{phases:final.seq,moves:final.verified,outcome:final.receipts[1].output.status,staleApprovalBlocked:true},
      teaching:{workflows:components.length,examples:6,uncertainWithheld:true}
    };
  }finally{board.close();}
}

async function exercise(){
  const started=Date.now(),build=signature(false);
  const base=mkdtempSync(join(realpathSync.native(tmpdir()),'practice-'));
  try{
    const inputs=histories(base);
    const facts=await research(inputs);
    const connected=await planAndTeach(join(base,'book'),facts);
    const feedback=await feedbackProof();
    assert.ok(feedback.counterexampleVetoed&&feedback.shadowRolledBack&&!feedback.automaticAction&&!feedback.modelCalls);
    const learning={heldOut:feedback.heldOut,misses:feedback.counterexampleMisses,vetoed:true,rolledBack:true};
    const migration=migrate(base,inputs);
    assert.equal(signature(false),build);
    return standaloneReceipt(build,started,Date.now(),{...connected,research:facts.stats,learning,migration});
  }finally{rmSync(base,{recursive:true,force:true});}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.length!==2)throw Error('The standalone fixture takes no paths');
  delete process.env.PRINCIPAL_CHECKOUTS;
  console.log(JSON.stringify(await exercise()));
}
