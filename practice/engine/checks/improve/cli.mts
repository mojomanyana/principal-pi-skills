import {compareAdvice,readTimeline} from '../attention-replay.mts';
import {dashboardData,scripted} from './data.mts';
import {check,propose,stress,type Dataset} from './policy.mts';
import {Registry} from './registry.mts';

const usage='Use demo, evaluate, stress, propose, show, activate, status, preview or rollback. Only fictional training data is used here.';
function evidence(args:string[]){
  if(args.length===1&&args[0]==='--scripted')return scripted();
  check(args[0]==='--feedback'&&args[1]&&(args.length===2||args.length===4&&args[2]==='--review'&&args[3]),usage);
  return dashboardData(args[1],args[3]);
}
// Compare against immediate reminders without opening a registry or storing a
// proposal. Eligibility for an opt-in shadow trial is not evidence of a gain.
export function evaluate(data:Dataset){
  const {report:r}=propose(data);
  const {control,selected,regressions}=r.heldOut;
  const verdict=regressions?'regression':!r.eligibleForShadow?'held':
    selected.loss<control.loss?'improved':'no-gain';
  const fit=r.training.candidates.find(c=>c.windowMs===r.windowMs)!;
  return {
    source:r.source,baselineMs:r.currentMs,windowMs:r.windowMs,verdict,reasons:r.reasons,
    training:{histories:r.training.histories,controlLoss:r.training.control.loss,selectedLoss:fit.loss},
    heldOut:r.heldOut,
    remindersAvoided:control.reminders-selected.reminders,
    additionalMisses:selected.missed-control.missed,
    addedDelayMs:selected.totalDelayMs-control.totalDelayMs,
    eventEvaluations:r.eventEvaluations,modelCalls:r.modelCalls,automaticAction:false
  };
}
export function run([action,path,...args]:string[]){
  if(action==='demo'&&!path&&args.length===0)return propose(scripted());
  if(action==='stress')return stress(evidence([path,...args]));
  if(action==='evaluate'){
    const data=evidence([path,...args]);
    if(!data.training.length||!data.heldOut.length){
      // Never manufacture a holdout or count malformed labels as reviews.
      for(const sample of [...data.training,...data.heldOut])compareAdvice(sample.rows,sample.labels);
      return {source:data.source,verdict:'insufficient',training:{histories:data.training.length},
        heldOut:{histories:data.heldOut.length},windowMs:null,automaticAction:false,modelCalls:0,
        reasons:['Collect more distinct reviewed histories. Both partitions need independent examples.']};
    }
    return evaluate(data);
  }
  check(!!path&&['propose','show','activate','status','preview','rollback'].includes(action),usage);
  const data=action==='propose'?evidence(args):action==='activate'?evidence(args.slice(2)):undefined;
  const db=new Registry(path,action==='propose'?'propose':['activate','rollback'].includes(action)?'change':'read');
  try{
    if(action==='propose')return db.draft(data!);
    if(action==='show'&&args.length===1)return db.show(args[0]);
    if(action==='status'&&!args.length)return db.status();
    if(action==='activate')return db.activate(args[0],data!,args[1]);
    if(action==='rollback'&&args.length===2&&/^[1-9][0-9]*$/.test(args[0]))return db.rollback(Number(args[0]),args[1]);
    if(action==='preview'&&args.length===2)return db.preview(readTimeline(args[0],args[1]));
    throw Error(usage);
  }finally{db.close();}
}
