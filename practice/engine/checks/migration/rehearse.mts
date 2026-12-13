import {createHash} from 'node:crypto';
import {mkdirSync,readdirSync,renameSync,writeFileSync} from 'node:fs';
import {join,dirname,relative,resolve,basename,isAbsolute} from 'node:path';
import {kind,smallFile,directory,git,init,requireCheck,oid,scratch,tagMap,transfer,validateStore} from './git.mts';

type Artifact={manifest:string;name:string;version:string;dependencies:string[]};
type Component={id:string;commit:string;manifest:string;sha256:string;name:string;version:string;artifacts:Artifact[]};
export type Spec=Component[];
type Tag={name:string;hash:string};
type Project={id:string;pin:string;input:'missing'|'snapshot'|'unsupported'|'incomplete'|'history';
  manifestVerified:boolean;artifacts:string[];missingArtifacts:string[];tree?:string;commits?:number;
  tags:Tag[];omittedTags:number;issues:string[]};
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');

function checkSpec(spec:Spec){
  const ids=new Set(),names=new Set(),commits=new Set();
  requireCheck(spec.length>0,'empty spec');
  for(const p of spec){
    requireCheck(/^[a-z0-9][a-z0-9-]{0,60}$/.test(p.id)&&!ids.has(p.id)&&oid(p.commit)&&!commits.has(p.commit)
      &&/^[a-f0-9]{64}$/.test(p.sha256)&&p.artifacts.length>0,'duplicate or invalid component');
    ids.add(p.id);commits.add(p.commit);
    for(const file of [p.manifest,...p.artifacts.map(a=>a.manifest)])
      requireCheck(/^(?:[A-Za-z0-9_-]+\/)*package\.json$/.test(file),'unsafe manifest path');
    const earlier=new Set();
    for(const item of p.artifacts){
      requireCheck(!names.has(item.name)&&item.dependencies.every(n=>earlier.has(n)),'duplicate package or dependency out of order');
      names.add(item.name);earlier.add(item.name);
    }
  }
}
function checkPackages(p:Component,row:Project,read:(file:string)=>string){
  function match(file:string,name:string,version:string,digest?:string){
    try{
      const data=read(file).replaceAll('\r\n','\n').trimEnd();
      const pkg=JSON.parse(data);
      return (!digest||sha(data)===digest)&&pkg.name===name&&pkg.version===version;
    }catch{return false;}
  }
  row.manifestVerified=match(p.manifest,p.name,p.version,p.sha256);
  if(!row.manifestVerified)row.issues.push('Pinned manifest missing or changed');
  for(const item of p.artifacts){
    if(match(item.manifest,item.name,item.version))row.artifacts.push(item.name);
    else row.missingArtifacts.push(item.name);
  }
  if(row.missingArtifacts.length)row.issues.push('Public package manifests missing or mismatched');
}
function store(base:string,id:string){
  const path=join(base,id);
  return kind(join(path,'.git'))!=='missing'?join(path,'.git'):path;
}

function inspect(cwd:string,reader:string,base:string,spec:Spec){
  checkSpec(spec);
  directory(base);
  const projects=spec.map(p=>{
    const path=join(base,p.id);
    const row:Project={id:p.id,pin:p.commit,input:'missing',manifestVerified:false,artifacts:[],
      missingArtifacts:p.artifacts.map(a=>a.name),tags:[],omittedTags:0,issues:[]};
    if(kind(path)==='missing'){row.issues.push('Missing repository');return row;}
    try{
      row.input='unsupported';directory(path);
      const repo=store(base,p.id);
      if(repo===path&&kind(join(path,'HEAD'))==='missing'){
        row.input='snapshot';row.issues.push('Snapshot only. Pinned history unavailable');
        row.missingArtifacts=[];
        checkPackages(p,row,file=>{
          const target=join(path,file);directory(dirname(target));
          return smallFile(target);
        });
        return row;
      }
      const objects=validateStore(repo);
      row.input='incomplete';
      const read=(...args:string[])=>git(cwd,reader,args,{objects});
      requireCheck(read('cat-file','-t',p.commit)==='commit','missing pin');
      const history=new Set(read('rev-list',p.commit).split('\n'));
      row.commits=history.size;
      const closure=read('rev-list','--objects','--no-object-names','--missing=error',p.commit);
      const types=git(cwd,reader,['cat-file','--batch-check=%(objecttype)'],{objects,input:closure+'\n'});
      requireCheck(types.split('\n').every(t=>['commit','tree','blob'].includes(t)),'incomplete closure');
      row.tree=read('rev-parse',p.commit+'^{tree}');
      requireCheck(oid(row.tree),'missing tree');
      requireCheck(!/(?:^|\0)160000 commit /.test(read('ls-tree','-rz',p.commit)),'submodule');
      row.missingArtifacts=[];
      checkPackages(p,row,file=>{
        const entry=read('ls-tree',p.commit,'--',file);
        requireCheck(/^100(?:644|755) blob /.test(entry),'missing manifest');
        return read('cat-file','blob',p.commit+':'+file);
      });
      for(const tag of tagMap(repo)){
        const target=read('rev-parse','--verify',tag.hash+'^{}');
        if(history.has(target))row.tags.push(tag);else row.omittedTags++;
      }
      row.input='history';
    }catch(e){
      const issue=(e as Error).message;
      row.issues.push(['shallow history','external or partial object store','tag name collision','submodule','unsupported tag'].includes(issue)
        ?issue:'No complete supported object store for this pin');
    }
    return row;
  });
  const ready=projects.every(p=>p.input==='history'&&!p.issues.length);
  const report={schema:1,ready,publish:false,projects};
  return {...report,lock:sha(JSON.stringify(report))};
}
type Report=ReturnType<typeof inspect>;

export function preflight(base:string,spec:Spec){
  return scratch(cwd=>inspect(cwd,init(cwd,'reader.git'),resolve(base),spec));
}
const under=(child:string,base:string)=>{
  const rel=relative(base,child);
  return !isAbsolute(rel)&&rel!=='..'&&!/^\.\.[\\/]/.test(rel);
};
function checkDestination(base:string,dest:string){
  directory(dirname(dest));
  requireCheck(!under(dest,base)&&kind(dest)==='missing'&&/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(basename(dest)),'use a new staging directory outside the sources');
  for(let p=dirname(dest);;p=dirname(p)){
    requireCheck(kind(join(p,'.git'))==='missing'&&!(kind(join(p,'HEAD'))==='file'&&kind(join(p,'objects'))==='directory'),
      'staging inside an existing Git repository is not allowed');
    if(p===dirname(p))break;
  }
}
function tree(cwd:string,repo:string,entries:[string,string][]){
  return git(cwd,repo,['mktree'],{input:entries.map(([name,hash])=>'040000 tree '+hash+'\t'+name+'\n').join('')});
}
function integration(cwd:string,repo:string,report:Report){
  const projects=tree(cwd,repo,report.projects.map(p=>[p.id,p.tree!]));
  const root=tree(cwd,repo,[['projects',projects]]);
  return git(cwd,repo,['commit-tree',root,...report.projects.flatMap(p=>['-p',p.pin])],
    {input:'Local Principal rehearsal '+report.lock+'\n'});
}
function verifyObjects(cwd:string,reader:string,repo:string,report:Report,commit:string){
  const objects=validateStore(repo);
  const refs=join(repo,'refs');
  requireCheck(smallFile(join(repo,'HEAD')).trim()==='ref: refs/heads/rehearsal','unexpected HEAD');
  requireCheck(kind(join(repo,'packed-refs'))==='missing','unexpected packed refs');
  const heads=join(refs,'heads');directory(heads);
  requireCheck(readdirSync(heads).join()==='rehearsal'&&smallFile(join(heads,'rehearsal')).trim()===commit,'branch changed');
  requireCheck(readdirSync(refs).every(n=>n==='heads'||n==='tags'),'extra references');
  const actual=tagMap(repo).map(t=>t.name+'='+t.hash).sort();
  const tags=report.projects.flatMap(p=>p.tags.map(t=>({...t,name:p.id+'/'+t.name})));
  const expected=tags.map(t=>t.name+'='+t.hash).sort();
  requireCheck(JSON.stringify(actual)===JSON.stringify(expected),'tag set changed');
  const read=(...args:string[])=>git(cwd,reader,args,{objects});
  const extras=read('fsck','--strict','--full','--no-reflogs','--unreachable',commit,...tags.map(t=>t.hash));
  requireCheck(!extras,'unexpected unreachable objects');
  requireCheck(read('rev-list','--parents','-n','1',commit)===[commit,...report.projects.map(p=>p.pin)].join(' '),'parents changed');
  requireCheck(read('ls-tree','--name-only',commit)==='projects','extra root entries');
  requireCheck(read('ls-tree','--name-only',commit+':projects').split('\n').join()===report.projects.map(p=>p.id).sort().join(),'project set changed');
  for(const p of report.projects){
    requireCheck(read('rev-parse',commit+':projects/'+p.id)===p.tree&&read('rev-parse',p.pin+'^{tree}')===p.tree,'subtree mismatch');
  }
  return {verified:true,commit,lock:report.lock,projects:report.projects.length,tags:tags.length,publish:false};
}

// The digest supplied by the operator pins the input set, tag selection and chosen source tips.
export function rehearse(source:string,destination:string,lock:string,spec:Spec){
  const base=resolve(source),dest=resolve(destination);
  return scratch(cwd=>{
    const reader=init(cwd,'reader.git');
    const initial=spec,definition=JSON.stringify(initial);
    const report=inspect(cwd,reader,base,initial);
    requireCheck(report.ready,'preflight blocked');
    requireCheck(lock===report.lock,'inputs changed since preflight');
    checkDestination(base,dest);
    mkdirSync(dest,{mode:0o700});
    const repo=init(dest,'rehearsal.git');
    for(const [index,p] of report.projects.entries()){
      const objects=validateStore(store(base,p.id));
      transfer(cwd,reader,objects,repo,[p.pin,...p.tags.map(t=>t.hash)],index);
      for(const t of p.tags)git(cwd,repo,['update-ref','refs/tags/'+p.id+'/'+t.name,t.hash,'']);
    }
    const commit=integration(cwd,repo,report);
    git(cwd,repo,['update-ref','refs/heads/rehearsal',commit,'']);
    const checked=verifyObjects(cwd,reader,repo,report,commit);
    // A valid copy of the old objects cannot tell us whether a reviewed tag
    // moved or its source became incomplete while those objects were copied.
    const current=spec;
    requireCheck(JSON.stringify(current)===definition&&inspect(cwd,reader,base,current).lock===lock,
      'inputs changed during import. Review a new preflight and use fresh staging');
    const receipt=join(dest,'receipt.json'),pending=receipt+'.part';
    const bytes=JSON.stringify({report,commit},null,2)+'\n';
    writeFileSync(pending,bytes,{mode:0o600,flag:'wx',flush:true});
    requireCheck(smallFile(pending)===bytes&&kind(receipt)==='missing','receipt changed during import');
    renameSync(pending,receipt);
    return checked;
  });
}

export function verify(destination:string,lock:string,spec:Spec){
  checkSpec(spec);
  const dest=resolve(destination);directory(dest);
  const receipt=join(dest,'receipt.json');
  requireCheck(kind(receipt+'.part')==='missing'&&kind(receipt)==='file',
    'incomplete staging. Leave it isolated and use a fresh directory');
  const {report,commit}=JSON.parse(smallFile(receipt)) as {report:Report;commit:string};
  const {lock:recorded,...data}=report;
  requireCheck(oid(commit)&&report.ready===true&&report.publish===false&&recorded===lock&&sha(JSON.stringify(data))===lock,'receipt or lock mismatch');
  requireCheck(report.projects.length===spec.length&&report.projects.every((p,i)=>p.id===spec[i].id&&p.pin===spec[i].commit&&
    oid(p.tree!)&&p.tags.every(t=>oid(t.hash))),'source pins changed');
  return scratch(cwd=>{
    const reader=init(cwd,'reader.git');
    const repo=join(dest,'rehearsal.git');
    const checked=verifyObjects(cwd,reader,repo,report,commit);
    // Recompute the only expected integration commit using staging as a read-only alternate.
    const objects=validateStore(repo);
    const expected=git(cwd,reader,['commit-tree',git(cwd,reader,['rev-parse',commit+'^{tree}'],{objects}),
      ...report.projects.flatMap(p=>['-p',p.pin])],{objects,input:'Local Principal rehearsal '+lock+'\n'});
    requireCheck(commit===expected,'integration commit changed');
    return checked;
  });
}
