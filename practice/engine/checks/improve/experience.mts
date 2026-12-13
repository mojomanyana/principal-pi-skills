// Score a single extra condition check. This report has no activation path.
// Rows are completed, replay-verified lab runs in completion order.
export type Sample={phase:number;before:'clear'|'blocked';after:'clear'|'blocked'};
export function evaluateRuns(histories:Sample[][]){
  const total=histories.length;
  const base={completed:total,automaticAction:false,activated:false};
  if(total<5)return {...base,verdict:'insufficient',needed:5-total};
  const cut=Math.floor(total*0.6);
  const train=histories.slice(0,cut).flat(),test=histories.slice(cut).flat();
  type Candidate={phase:number;before:Sample['before']};
  function score(rows:Sample[],candidate:Candidate){
    let changes=0,caught=0,extra=0;
    for(const row of rows){
      const changed=row.before!==row.after;
      if(changed)changes++;
      if(row.phase!==candidate.phase||row.before!==candidate.before)continue;
      if(changed)caught++;else extra++;
    }
    // One unnecessary check costs one avoided stale suggestion in this lab metric.
    return {changes,caught,extra,missed:changes-caught,gain:caught-extra};
  }
  const candidates:Candidate[]=[];
  for(let phase=2;phase<=8;phase++)for(const before of ['blocked','clear'] as const)candidates.push({phase,before});
  const selected=candidates.map(rule=>({rule,training:score(train,rule)}))
    .sort((a,b)=>b.training.gain-a.training.gain||a.training.extra-b.training.extra)[0];
  const counts={...base,trainingRuns:cut,heldOutRuns:total-cut};
  if(selected.training.gain<=0||selected.training.caught<2)return {...counts,verdict:'no-pattern'};
  // Freeze the candidate before looking at later cases. Never try another rule on a loss.
  const heldOut=score(test,selected.rule);
  const verdict=heldOut.extra>0?'regression':heldOut.gain>0?'review':'no-gain';
  return {...counts,...selected,heldOut,verdict};
}
