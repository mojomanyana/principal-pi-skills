import assert from 'node:assert/strict';
import test from 'node:test';
import { plan, registry } from './release-plan.mjs';
const single='projects/demo-5/index.mjs';
const multi='projects/demo-2/helper/index.mjs';
test('five independent namespaces own nine fictional artifacts',()=>{
  const ids=Object.keys(registry);
  assert.equal(ids.length,5);
  const all=[];
  for (const id of ids) {
    const rows=registry[id].artifacts;
    const result=plan(['projects/'+id+'/package.json'],id+'/v'+rows[0].version);
    assert.deepEqual(result.groups,[id]);assert.equal(result.publish,false);
    assert.deepEqual(result.selected,rows.map(a=>a.name));
    all.push(...result.selected);
  }
  assert.equal(new Set(all).size,9);
  assert.equal(all.length,9);
});
test('an unrelated edit keeps dependency order and tag isolation',()=>{
  const r=plan([single,multi],'demo-2/v1.0.0');
  assert.deepEqual(r.selected,['example-demo-2-helper','example-demo-2']);
  assert.deepEqual(plan([single,multi],'demo-5/v1.0.0').selected,['example-demo-5']);
});
test('shared checks widen verification without scheduling a publication',()=>{
  const r=plan(['contracts/v1/schema.json',single]);
  assert.equal(r.verify.length,7);assert.deepEqual(r.selected,[]);assert.deepEqual(r.groups,['demo-5']);
  assert.deepEqual(plan(['projects/pi-director/index.mts']).groups,[]);
});
test('computer remains a private verification target even with a version tag',()=>{
  const path='projects/pi-computer/cli.mts';
  assert.deepEqual(plan([path]),{verify:['pi-computer'],groups:[],selected:[],publish:false});
  assert.throws(()=>plan([path],'pi-computer/v1.0.0'));
});
test('generic, conflicting, stale and private release tags are rejected',()=>{
  for(const tag of ['v1.0.0','demo-5/v1.0.1','demo-1/v1.0.0','pi-director/v0.1.0','demo-5/v01.0.0']) {
    assert.throws(()=>plan([single],tag));
  }
});
test('reject unknown paths and traversal. Normalize Windows separators',()=>{
  for(const p of ['unknown.ts','projects/x/p','/abs','C:/test','projects/demo-1/../file'])assert.throws(()=>plan([p]));
  assert.deepEqual(plan([single.replaceAll('/','\\')]),plan([single]));
});
