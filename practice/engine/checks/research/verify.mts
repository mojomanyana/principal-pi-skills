// The verifier owns the questions, scope and release targets. Workers cannot add facts.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

export const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
export const runtime=Object.freeze({node:'24.22.3',pi:'1.9.0'});
export type Target={
  project:string;file:string;sha256:string;commit:string;name:string;version:string;
  mappedCommit:string;versions:string[];
};
type Fact={pointer:string;value:string};
type Fit='satisfies'|'unconstrained'|'undeclared'|'incompatible'|'unrecognized';
export type Finding={
  project:string;file:string;sha256:string;commit:string;facts:Fact[];
  declares:{node:Fit;pi:Fit};
};
export type Gap={project:string;reason:'source-unavailable'|'source-changed'|'invalid-manifest'|'claim-rejected'|
  'identity-conflict'|'version-conflict'|'revision-conflict'|'runtime-conflict'|'unsupported-range'|
  'budget'|'timeout'|'aborted'|'worker-error'};
export type Outcome=Finding|Gap;

export function fit(range:string|undefined,actual:string):Fit{
  if(range===undefined)return 'undeclared';
  if(range==='*')return 'unconstrained';
  // A deliberately small subset of npm semver covers the five source snapshots.
  const match=/^(>=)?(0|[1-9]\d{0,6})(?:\.(0|[1-9]\d{0,6})(?:\.(0|[1-9]\d{0,6}))?)?$/.exec(range);
  if(!match||(!match[1]&&match[4]===undefined))return 'unrecognized';
  const selected=actual.split('.').map(Number);
  for(let i=0;i<3;i++){
    const required=Number(match[2+i]??0);
    if(selected[i]!==required)return match[1]&&selected[i]>required?'satisfies':'incompatible';
  }
  return 'satisfies';
}

const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const fields=['/name','/version','/engines/node','/peerDependencies/@earendil-works~1pi-coding-agent'];
function at(value:unknown,pointer:string){
  for(const piece of pointer.slice(1).split('/')){
    const key=piece.replaceAll('~1','/').replaceAll('~0','~');
    if(!object(value)||!Object.hasOwn(value,key))return undefined;
    value=value[key];
  }
  return value;
}

// Bind the declaration to a whole normalized source digest and its exact JSON Pointer.
// A contradictory requirement withholds that project's finding. Do not echo bad values.
export function verify(t:Target,text:string,reply:unknown):Outcome{
  const gap=(reason:Gap['reason']):Gap=>({project:t.project,reason});
  if(digest(text)!==t.sha256)return gap('source-changed');
  let pkg:unknown;
  try{pkg=JSON.parse(text);}catch{return gap('invalid-manifest');}
  if(!object(pkg)||['engines','peerDependencies'].some(key=>Object.hasOwn(pkg,key)&&!object(pkg[key])))
    return gap('invalid-manifest');
  const facts:Fact[]=[];
  for(const pointer of fields){
    const value=at(pkg,pointer);
    if(value===undefined&&pointer!==fields[0]&&pointer!==fields[1])continue;
    if(typeof value!=='string'||!value.length||value.length>128||/[\x00-\x1f]/.test(value))return gap('invalid-manifest');
    facts.push({pointer,value});
  }
  const {project,file,sha256,commit}=t;
  if(!isDeepStrictEqual(reply,{project,sha256,facts}))return gap('claim-rejected');
  if(t.commit!==t.mappedCommit)return gap('revision-conflict');
  if(facts[0].value!==t.name)return gap('identity-conflict');
  if(facts[1].value!==t.version||!t.versions.length||t.versions.some(v=>v!==t.version))return gap('version-conflict');
  const range=(pointer:string)=>facts.find(f=>f.pointer===pointer)?.value;
  const declares={node:fit(range(fields[2]),runtime.node),pi:fit(range(fields[3]),runtime.pi)};
  if(Object.values(declares).includes('incompatible'))return gap('runtime-conflict');
  if(Object.values(declares).includes('unrecognized'))return gap('unsupported-range');
  return {project,file,sha256,commit,facts,declares};
}
