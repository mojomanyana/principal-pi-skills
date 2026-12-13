import {isDeepStrictEqual} from 'node:util';
// Read-only summary of recorded local proofs. No worker, model, device or ledger access.
import {createHash} from 'node:crypto';

function requireValue(ok:unknown):asserts ok{if(!ok)throw Error('Incomplete readiness evidence');}
function hash(value:unknown){
  requireValue(typeof value==='string'&&/^[a-f0-9]{64}$/.test(value));
  return value;
}
function digest(value:unknown){return createHash('sha256').update(JSON.stringify(value)).digest('hex');}

const demoEvidence={
  planning:{jobs:2,separateApprovals:2,restarts:1,historyPreserved:true},
  memory:{recalled:2,missingScopeBlocked:true,withdrawalHeld:true},
  computer:{phases:2,moves:7,outcome:'blocked',staleApprovalBlocked:true},
  teaching:{workflows:2,examples:6,uncertainWithheld:true},
  research:{manifests:5,workers:3,facts:20,revoked:true},
  learning:{heldOut:7,misses:4,vetoed:true,rolledBack:true},
  migration:{projects:5,packages:9,commits:11,tags:5,changedTagRejected:true}
};
export function standaloneReceipt(build:string,started:number,finished:number,evidence:unknown){
  requireValue(Number.isSafeInteger(started)&&started>0&&Number.isSafeInteger(finished)&&finished>=started);
  requireValue(isDeepStrictEqual(evidence,demoEvidence));
  const body={kind:'standalone-v1',synthetic:true,build:hash(build),started,finished,evidence:structuredClone(demoEvidence),
    release:'hold',publish:false,modelCalls:0,deviceActions:0,recordedMedia:false};
  return {...body,digest:digest(body)};
}
