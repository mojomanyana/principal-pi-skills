// Portable, deterministic example. No Pi, UI, model, filesystem or network dependencies.
// A human supplies the annotations. This file does not interpret speech.
export type Format = 'pdf' | 'web'
export type Importance = 'required' | 'optional'
export type Label = 'hold' | 'continue-checks'
export type Gap = { importance: Importance; format: Format }
export type Trace = {
  id: string
  atSeconds: number
  transcript: string
  gap: Gap
  scope: 'reusable' | 'once' | 'unsure'
  decision: Label
}
export type Rule = {
  feature: 'importance' | 'format'
  holdWhen: Importance | Format
}
export type Draft = {
  state: 'ambiguous' | 'inconsistent' | 'review'
  candidates: Rule[]
  evidence: {id: string; atSeconds: number}[]
  excluded: {id: string; scope: string}[]
  question?: string
}
export type Case = {
  source: 'supported' | 'contradiction' | 'wrong-version' | 'unverified'
  gap: Gap | null
}
export type Result = {action:'ask' | Label; reason:string}

const hypotheses: Rule[] = [
  {feature:'importance', holdWhen:'required'},
  {feature:'importance', holdWhen:'optional'},
  {feature:'format', holdWhen:'pdf'},
  {feature:'format', holdWhen:'web'}
]
const possibleGaps: Gap[] = [
  {importance:'optional', format:'pdf'}, {importance:'required', format:'web'},
  {importance:'required', format:'pdf'}, {importance:'optional', format:'web'}
]

const classify = (rule: Rule, gap: Gap): Label =>
  gap[rule.feature] === rule.holdWhen ? 'hold' : 'continue-checks'

const validGap = (g: Gap) =>
  g != null && ['required','optional'].includes(g.importance) && ['pdf','web'].includes(g.format)

export function describe(rule: Rule): string {
  return 'Hold if the missing document has ' + rule.feature + ' = ' + rule.holdWhen
}

export function infer(traces: readonly Trace[]): Draft {
  const seen = new Set<string>()
  for (const t of traces) {
    if (!t || typeof t.id !== 'string' || !t.id.trim() || seen.has(t.id) ||
        !Number.isFinite(t.atSeconds) || t.atSeconds < 0 ||
        typeof t.transcript !== 'string' || !t.transcript.trim() || !validGap(t.gap) ||
        !['once','unsure','reusable'].includes(t.scope) || !['hold','continue-checks'].includes(t.decision)) {
      throw new Error('Invalid or duplicate annotation')
    }
    seen.add(t.id)
  }
  const teaching = traces.filter(t => t.scope === 'reusable')
  const evidence = teaching.map(({id,atSeconds})=>({id,atSeconds}))
  const excluded = traces.filter(t=>t.scope!=='reusable').map(({id,scope})=>({id,scope}))
  const candidates = hypotheses
    .filter(rule => teaching.every(t=>classify(rule,t.gap)===t.decision))
    .map(rule => ({...rule}))
  if (candidates.length === 0) {
    return {state:'inconsistent', candidates, evidence, excluded,
      question:'No allowed rule explains every example. Revisit the labels or identify another condition.'}
  }
  if (candidates.length > 1) {
    // Ask for the example that most evenly separates the remaining explanations.
    const split = (gap:Gap) => Math.abs(2*candidates.filter(r=>classify(r,gap)==='hold').length - candidates.length)
    const next = [...possibleGaps].sort((a,b)=>split(a)-split(b))[0]!
    return {state:'ambiguous', candidates, evidence, excluded,
      question:'If a missing source is marked ' + next.importance + ' and its format is ' +
        next.format.toUpperCase() + ', should the remaining checks continue?'}
  }
  return {state:'review', candidates, evidence, excluded}
}

// Simulation only. "continue-checks" has no authority to publish or take any action.
// An independent verifier supplies source status. The learned rule cannot override it.
export function preview(draft: Draft, observation: Case): Result {
  if (!observation || observation.source!=='supported') {
    if (observation?.source==='contradiction' || observation?.source==='wrong-version') {
      return {action:'hold',reason:observation.source}
    }
    return {action:'ask',reason:'unverified-source'}
  }
  if (observation.gap===null) return {action:'continue-checks',reason:'no-gap'}
  if (!validGap(observation.gap)) return {action:'ask',reason:'unknown-gap'}
  if (draft?.state!=='review' || draft.candidates?.length!==1) {
    return {action:'ask',reason:'no-unique-rule'}
  }
  const rule = draft.candidates[0]
  if (!rule || !hypotheses.some(h=>h.feature===rule.feature && h.holdWhen===rule.holdWhen)) {
    return {action:'ask',reason:'unknown-rule'}
  }
  return {action:classify(rule,observation.gap),reason:rule.feature+'='+observation.gap[rule.feature]}
}
