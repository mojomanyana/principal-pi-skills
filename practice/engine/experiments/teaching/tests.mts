import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {infer,preview} from './rules.mts'
import type {Trace, Case, Gap} from './rules.mts'

const rows:Trace[]=JSON.parse(readFileSync(new URL('./demonstrations.json',import.meta.url),'utf8'))
const initial=infer(rows.slice(0,2))
const draft=infer(rows)
const unseen: Case={source:'supported',gap:{importance:'required', format:'web'}}

test('No evidence or insufficient evidence requires a question',()=>{
  assert.equal(infer([]).state,'ambiguous')
  assert.equal(initial.state,'ambiguous')
  assert.equal(initial.candidates.length,2)
  assert.match(initial.question!,/optional .*PDF/)
  assert.equal(preview(initial,unseen).action,'ask')
})
test('Once and unclear scopes stay out of the reusable rule',()=>{
  const after=infer(rows.slice(0,3))
  const unclear=infer([...rows.slice(0,2),{...rows[2]!,scope:'unsure'}])
  for(const r of [after,unclear]){
    assert.deepEqual(r.candidates,initial.candidates)
    assert.deepEqual(r.evidence,initial.evidence)
    assert.equal(r.excluded.length,1)
  }
  assert.equal(preview(draft,{source:'supported',gap:rows[2]!.gap}).action,'hold')
})
test('Correction eliminates the PDF shortcut and retains source locations',()=>{
  assert.equal(draft.state,'review')
  assert.deepEqual(draft.candidates,[{feature:'importance',holdWhen:'required'}])
  assert.deepEqual(draft.evidence,[{id:'run-a',atSeconds:14},{id:'run-b',atSeconds:32},{id:'run-d',atSeconds:27}])
  assert.deepEqual(draft.excluded,[{id:'run-c',scope:'once'}])
  assert.ok(!JSON.stringify(draft).includes(rows[2]!.transcript))
})
test('Unseen combination holds for the right reason',()=>{
  assert.deepEqual(preview(draft,unseen),{action:'hold',reason:'importance=required'})
})
test('Every combination of required or optional and PDF or web gives the right action',()=>{
  const table=[['pdf','required','hold'],['web','required','hold'],
               ['web','optional','continue-checks'],['pdf','optional','continue-checks']] as const
  for(const [format,importance,expected] of table){
    assert.equal(preview(draft,{source:'supported',gap:{format,importance}}).action,expected)
  }
})
test('Independent evidence constraints override a permissive recommendation',()=>{
  const gap:Gap={format:'pdf',importance:'optional'}
  assert.deepEqual(preview(draft,{source:'contradiction',gap}),{action:'hold',reason:'contradiction'})
  assert.deepEqual(preview(draft,{source:'wrong-version',gap:null}),{action:'hold',reason:'wrong-version'})
  assert.equal(preview(draft,{source:'unverified',gap:null}).action,'ask')
  assert.equal(preview(draft,{source:'supported',gap:null}).action,'continue-checks')
})
test('Contradictory reusable labels fail closed',()=>{
  const conflict=infer(rows.map(t=>({...t,scope:'reusable' as const})))
  assert.equal(conflict.state,'inconsistent')
  assert.equal(preview(conflict,unseen).action,'ask')
})
test('Classification survives a JSON round trip and demonstrations in another order',()=>{
  assert.deepEqual(preview(JSON.parse(JSON.stringify(draft)),unseen),preview(draft,unseen))
  assert.deepEqual(infer([...rows].reverse()).candidates,draft.candidates)
})
test('Unknown scope or duplicate IDs cannot silently change the candidate',()=>{
  assert.throws(()=>infer([...rows,rows[0]!]),/Invalid or duplicate/)
  assert.throws(()=>infer([{...rows[0]!,scope:'unknown'} as unknown as Trace]),/Invalid or duplicate/)
  assert.equal(preview(draft,{source:'supported',gap:{format:'pdf'} as Gap}).action,'ask')
})
test('Negative control catches a plausible but wrong rule',()=>{
  const shortcut={...draft,candidates:[{feature:'format',holdWhen:'pdf'} as const]}
  assert.notEqual(preview(shortcut,unseen).action,'hold')
  assert.notEqual(preview(shortcut,{source:'supported',gap:rows[3]!.gap}).action,'continue-checks')
})
test('Another set of labels changes the selected rule instead of hard-coding the answer',()=>{
  const alternative=infer(rows.map(t=>t.id==='run-d'?{...t,decision:'hold'}:t))
  assert.deepEqual(alternative.candidates,[{feature:'format',holdWhen:'pdf'}])
})
