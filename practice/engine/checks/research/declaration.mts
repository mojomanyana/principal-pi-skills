import {isGrant} from './engine.mts';
import type {Finding} from './verify.mts';

export type Declaration=Finding & {unresolved:number};

export function readDeclaration(grant:unknown,project:string):Declaration{
  if(!isGrant(grant))throw Error('Expected an issued research grant');
  const brief=grant.read('bookie');
  if(brief.projects.length!==1||brief.projects[0].project!==project)
    throw Error('Use a single-project Bookie grant for the requested project');
  return {...brief.projects[0],unresolved:brief.unresolved};
}

export function describe(d:Declaration){
  const facts=d.facts.map(f=>f.pointer+'='+JSON.stringify(f.value)).join(', ');
  const coverage=d.unresolved?'Partial batch with '+d.unresolved+' unresolved.':'Complete batch.';
  return d.file+' declares '+facts+'. Source declarations only. '+coverage;
}

// No installed project can contribute a current source declaration to a
// synthetic exercise. Only the transient coordinator grant can be read.
export function currentDeclaration(_d:Declaration,_scope:string,_kind:string,_text:string){return false;}
