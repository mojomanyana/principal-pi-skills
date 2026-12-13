// No Git command ever runs against an input repo's working copy or configuration.
// Read objects through a private temporary bare store. Send only pinned closures to staging.
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync,realpathSync,mkdirSync,openSync,closeSync,lstatSync,readFileSync,readdirSync} from 'node:fs';
import {join,dirname,delimiter,basename,resolve} from 'node:path';
import {tmpdir} from 'node:os';

export function requireCheck(value:unknown,message:string):asserts value {
  if(!value)throw Error(message);
}
export const oid=(value:string)=>/^[a-f0-9]{40}$/.test(value);
export function kind(path:string){
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(!stat)return 'missing';
  return stat.isDirectory()?'directory':stat.isFile()?'file':'unsafe';
}
export function directory(path:string){
  requireCheck(kind(path)==='directory'&&resolve(realpathSync.native(path))===resolve(path),'expected a real local directory');
}
export function smallFile(path:string){
  requireCheck(kind(path)==='file'&&lstatSync(path).size<=2*1024*1024,'missing or unsafe file');
  return readFileSync(path,'utf8');
}
export function scratch<T>(use:(folder:string)=>T):T{
  const parent=realpathSync.native(tmpdir());
  const path=mkdtempSync(join(parent,'principal-migration-'));
  try{return use(path);}
  finally{
    const absolute=realpathSync.native(path);
    requireCheck(dirname(absolute)===parent&&absolute===path&&basename(absolute).startsWith('principal-migration-'),'scratch identity changed');
    rmSync(absolute,{recursive:true,force:true});
  }
}

type Options={input?:string;objects?:string;read?:number;write?:number};
export function git(cwd:string,repo:string,args:string[],options:Options={}){
  const env:NodeJS.ProcessEnv={
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(cwd,'no-config'),GIT_ATTR_NOSYSTEM:'1',
    GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'',GIT_NO_REPLACE_OBJECTS:'1',
    GIT_TERMINAL_PROMPT:'0',GIT_LFS_SKIP_SMUDGE:'1',LC_ALL:'C',
    GIT_AUTHOR_NAME:'Principal rehearsal',GIT_AUTHOR_EMAIL:'rehearsal@example.invalid',
    GIT_COMMITTER_NAME:'Principal rehearsal',GIT_COMMITTER_EMAIL:'rehearsal@example.invalid',
    GIT_AUTHOR_DATE:'2000-01-01T00:00:00Z',GIT_COMMITTER_DATE:'2000-01-01T00:00:00Z'
  };
  for(const name of ['PATH','SystemRoot','WINDIR','TEMP','TMP','TMPDIR'])if(process.env[name])env[name]=process.env[name];
  if(options.objects){
    requireCheck(!options.objects.includes(delimiter)&&!options.objects.includes('"'),'unsupported object path');
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES=options.objects;
  }
  const child=spawnSync('git',['--git-dir='+repo,'-c','core.hooksPath='+join(cwd,'no-hooks'),
    '-c','core.fsmonitor=false','-c','protocol.allow=never','-c','commit.gpgSign=false','-c','gc.auto=0',...args],
    {cwd,env,stdio:[options.read??'pipe',options.write??'pipe','pipe'],encoding:'utf8',input:options.input,
      windowsHide:true,timeout:180000,maxBuffer:64*1024*1024});
  // Git diagnostics may include local paths and object contents. Only surface the failed operation.
  requireCheck(!child.error&&child.status===0,'Git '+args[0]+' failed');
  return (child.stdout||'').trimEnd();
}
export function init(cwd:string,name:string){
  const repo=join(cwd,name);
  requireCheck(kind(repo)==='missing','staging collision');
  mkdirSync(repo,{mode:0o700});
  git(cwd,repo,['init','--bare','--template=','--object-format=sha1','--initial-branch=rehearsal',repo]);
  return repo;
}

export function validateStore(repo:string){
  directory(repo);
  requireCheck(kind(join(repo,'shallow'))==='missing','shallow history');
  requireCheck(kind(join(repo,'info','grafts'))==='missing','grafted history');
  requireCheck(kind(join(repo,'reftable'))==='missing','reftable not supported');
  const objects=join(repo,'objects');
  directory(objects);
  requireCheck(!objects.includes(delimiter)&&!objects.includes('"'),'unsupported object path');
  function check(folder:string){
    for(const entry of readdirSync(folder,{withFileTypes:true})){
      requireCheck(entry.isDirectory()||entry.isFile(),'linked object store');
      requireCheck(!['alternates','http-alternates'].includes(entry.name.toLowerCase())&&!entry.name.toLowerCase().endsWith('.promisor'),
        'external or partial object store');
      if(entry.isDirectory())check(join(folder,entry.name));
    }
  }
  check(objects);
  return objects;
}

export function tagMap(repo:string){
  const tags=new Map<string,string>();
  const packed=join(repo,'packed-refs');
  if(kind(packed)!=='missing'){
    for(const line of smallFile(packed).split(/\r?\n/)){
      const [hash,ref]=line.split(' ');
      if(ref?.startsWith('refs/tags/'))tags.set(ref.slice(10),hash);
    }
  }
  const base=join(repo,'refs');
  directory(base);
  const folder=join(base,'tags');
  const walk=(path:string,prefix:string)=>{
    for(const entry of readdirSync(path,{withFileTypes:true})){
      const file=join(path,entry.name);
      if(entry.isDirectory())walk(file,prefix+entry.name+'/');
      else tags.set(prefix+entry.name,smallFile(file).trim());
    }
  };
  if(kind(folder)!=='missing'){directory(folder);walk(folder,'');}
  const folded=new Set<string>();
  return [...tags.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([name,hash])=>{
    requireCheck(oid(hash)&&/^[A-Za-z0-9_.+/-]+$/.test(name)&&name.length<=160&&!name.includes('..')&&
      name.split('/').every(s=>s&&!s.startsWith('.')&&!s.endsWith('.')&&!s.endsWith('.lock')),'unsupported tag');
    requireCheck(!folded.has(name.toLowerCase()),'tag name collision');
    folded.add(name.toLowerCase());
    return {name,hash};
  });
}

export function transfer(cwd:string,reader:string,objects:string,repo:string,tips:string[],index:number){
  // A binary pack can exceed the subprocess text buffer. Keep the spool in disposable storage.
  const file=join(cwd,'objects-'+index+'.pack');
  const fd=openSync(file,'wx',0o600);
  try{
    git(cwd,reader,['pack-objects','--revs','--stdout','--quiet','--no-reuse-delta'],
      {objects,input:tips.join('\n')+'\n',write:fd});
  }finally{closeSync(fd);}
  const source=openSync(file,'r');
  try{git(cwd,repo,['index-pack','--stdin','--strict'],{read:source});}
  finally{closeSync(source);}
}
