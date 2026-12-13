// Local preview only. Never executes git, package-manager or publishing commands.
import { readFileSync } from 'node:fs';
export const registry=JSON.parse(readFileSync(new URL('../release-groups.json', import.meta.url),'utf8'));
const keys=Object.keys(registry);
const local=['pi-director','pi-computer'];
export function plan(paths, tag) {
  if (!Array.isArray(paths) || !paths.length) throw Error('Supply changed paths, including both sides of any rename');
  const touched=new Set(), verify=new Set();
  for (const input of paths) {
    const p=input.replaceAll('\\','/');
    if (!p || p.startsWith('/') || p.includes(':') || p.includes('\0') ||
        p.split('/').some(s=>['','.','..'].includes(s))) throw Error('Invalid relative path');
    const [folder,owner,...tail]=p.split('/');
    if(folder==='projects') {
      if(!tail.length) throw Error('Missing project file');
      if(local.includes(owner)) {verify.add(owner);continue;}
      if(!Object.hasOwn(registry,owner)) throw Error('Unregistered project');
      touched.add(owner);verify.add(owner);
    } else if (['checks','contracts','shared','.github'].includes(folder) ||
      ['release-groups.json','package.json','pnpm-workspace.yaml','pnpm-lock.yaml'].includes(p)) {
      for(const id of [...keys,...local])verify.add(id);
    } else if(!['docs','experiments'].includes(folder) && !p.endsWith('.md')) throw Error('Unclassified path '+p);
  }
  const groups=keys.filter(key=>touched.has(key));
  let selected=[];
  if(tag) {
    const match=/^([a-z][a-z0-9-]*)\/v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(tag);
    if(!match || !touched.has(match[1])) throw Error('Tag must select exactly one changed project');
    const version=match.slice(2).join('.');
    const seen=new Set();
    for(const row of registry[match[1]].artifacts) {
      if(row.version!==version)throw Error('Tag does not match the recorded source version');
      if(seen.has(row.name)||row.dependencies.some(d=>!seen.has(d))) throw Error('Invalid artifact order');
      seen.add(row.name);
    }
    selected=[...seen];
  }
  return { verify:[...verify].sort(), groups, selected, publish:false };
}
