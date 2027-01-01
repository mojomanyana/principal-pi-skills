// A local nearest-neighbour text classifier. The only possible suggestions are
// labels observed in at least two reviewed examples. No external model or storage.
import {maxAnnotations,parseDemo,type Demo,type Mark} from './workflow.mts';
export type Cue={start:number;end:number;text:string};
type Label=Pick<Mark,'action'|'target'|'intent'>;
const labelOf=({action,target,intent}:Label)=>({action,target,intent});
const labelKey=(m:Label)=>JSON.stringify(labelOf(m));
export const captionLimit=4*1024*1024;
export function parseCaptions(source:string):Cue[]{
  if(typeof source!=='string'||source.length>captionLimit)throw Error('Use at most 4 MiB of plain WebVTT text.');
  const blocks=source.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim().split(/\n[ \t]*\n+/);
  if(blocks.shift()!=='WEBVTT'||!blocks.length||blocks.length>maxAnnotations)
    throw Error('Use a WEBVTT header, a blank line and 1 to 2,000 plain cues.');
  function time(t:string){
    const m=/^(?:(\d{2}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(t);
    if(!m)throw Error('Use hh:mm:ss.mmm or mm:ss.mmm timestamps.');
    return (((Number(m[1]||0)*60+Number(m[2]))*60)+Number(m[3]))*1000+Number(m[4]);
  }
  let last=0;
  return blocks.map((block,i)=>{
    const lines=block.split('\n');
    if(/^\d{1,8}$/.test(lines[0]))lines.shift();
    const pair=lines.shift()?.trim().split(/[ \t]+-->[ \t]+/);
    if(!pair||pair.length!==2)throw Error('Check the timestamp on cue '+(i+1)+'.');
    const start=time(pair[0]),end=time(pair[1]);
    const text=lines.join(' ').trim().normalize('NFC');
    if(start<last||end<=start||end>7200000||!text||text.length>5000||/[<>\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(text))
      throw Error('Check cue '+(i+1)+'. Use non-overlapping plain text within two hours and up to 5,000 characters per cue.');
    last=end;
    return {start,end,text};
  });
}
function words(s:string){
  return new Set((s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]).filter(w=>w.length>1));
}
const phraseKey=(s:string)=>[...words(s)].sort().join(' ');
function independent(demos:Demo[]){
  const media=demos.flatMap(d=>d.media?[d.media.sha256]:[]);
  if(new Set(demos.map(d=>d.id)).size!==demos.length||new Set(media).size!==media.length||
     new Set(demos.map(d=>d.goal.trim().normalize('NFC'))).size!==1)
    throw Error('Use independent examples of the same goal.');
}
export function trainLabels(examples:unknown[],withSpeech=true){
  if(examples.length<2||examples.length>16)throw Error('Choose 2 to 16 Teach examples.');
  const training=examples.map(parseDemo);
  independent(training);
  const owners=new Map<string,string>(),ambiguous=new Set<string>();
  const groups=new Map<string,{label:Label;rows:Map<string,Set<string>[]>}>();
  for(const d of training)for(const m of d.markers){
    if((m.scope??'reusable')!=='reusable')continue;
    const key=labelKey(m);
    if(withSpeech&&m.narration){
      const phrase=phraseKey(m.narration);
      if(owners.has(phrase)&&owners.get(phrase)!==key)ambiguous.add(phrase);
      owners.set(phrase,key);
    }
    if(!groups.has(key))groups.set(key,{label:labelOf(m),rows:new Map()});
    const group=groups.get(key)!;
    const vectors=group.rows.get(d.id)??[];
    vectors.push(words([m.action,m.target,m.intent].join(' ')));
    group.rows.set(d.id,vectors);
  }
  // Fit spoken vectors in a second pass once conflicting mappings are known.
  if(withSpeech)for(const d of training)for(const m of d.markers){
    if(m.narration&&(m.scope??'reusable')==='reusable'&&!ambiguous.has(phraseKey(m.narration)))
      groups.get(labelKey(m))!.rows.get(d.id)!.push(words(m.narration));
  }
  const usable=[...groups.values()].filter(g=>g.rows.size>=2);
  // Require two distinct demonstrations to support the result, even when
  // one example repeats a label. Conflicting and weak evidence abstain.
  function classify(text:string):Label|undefined{
    if(!text||text.length>5000||/\b(?:never|not|don['’]?t|skip|except|avoid|cancel|stop)\b/i.test(text))return;
    if(ambiguous.has(phraseKey(text)))return;
    const query=words(text);
    if(query.size<2)return;
    const ranked=usable.map(({label,rows})=>{
      const scores=[...rows.values()].map(row=>Math.max(...row.map(vector=>{
        let shared=0;
        for(const word of query)if(vector.has(word))shared++;
        return shared<2?0:shared/Math.sqrt(vector.size*query.size);
      }))).sort((a,b)=>b-a);
      return {label,score:scores[1]};
    }).sort((a,b)=>b.score-a.score);
    if(!ranked.length||ranked[0].score<0.55||ranked[0].score-(ranked[1]?.score??0)<0.15)return;
    return {...ranked[0].label};
  }
  return {classify,labels:usable.length,goal:training[0].goal};
}
// Review only. The caption itself stays in the private narration field.
// An unknown cue has blank labels and must be edited or removed before use.
export function captionDraft(cues:Cue[],id:string,goal:string,examples:Demo[]){
  const model=examples.length>=2?trainLabels(examples):undefined;
  if(!goal.trim()||goal.length>2000||model&&goal.trim()!==model.goal.trim())
    throw Error('Enter the same goal as the Teach examples. A goal may have up to 2,000 characters.');
  if(!/^caption-[a-f0-9]{32}$/.test(id)||!cues.length||cues.length>maxAnnotations)throw Error('Invalid caption draft.');
  let suggested=0;
  const markers=cues.map(cue=>{
    const label=model?.classify(cue.text);
    if(label)suggested++;
    return {atMs:cue.start,narration:cue.text,scope:'uncertain' as const,...(label??{action:'',target:'',intent:''})};
  });
  const demo:Demo={version:1,id,goal:goal.trim(),durationMs:cues.at(-1)!.end,markers};
  return {demo,suggested,unresolved:cues.length-suggested,approved:false,executable:false};
}

// Keep the coordinates of disputed labels inside Studio. Summaries contain
// only counts. A repeated phrase can disprove a mapping but cannot score a win.
type LabelPoint={id:string;index:number;atMs:number};
export function inspectLabels(teach:unknown[],validation:unknown[]){
  if(teach.length+validation.length>17||!validation.length)throw Error('Choose separate validation examples.');
  const train=teach.map(parseDemo),held=validation.map(parseDemo);
  independent([...train,...held]);
  if(held.some(d=>d.id.startsWith('caption-')))throw Error('Validate on independent, manually labelled examples.');
  const baseline=trainLabels(train,false),candidate=trainLabels(train,true);
  const first=new Map<string,{key:string;point:LabelPoint}>();
  const conflicts=new Map<string,{first:LabelPoint;other:LabelPoint}>();
  const seen=new Set<string>(),cases=new Set<string>(),frequency=new Map<string,number>();
  const issues:{kind:'conflict'|'wrong'|'lost';point:LabelPoint;other?:LabelPoint}[]=[];
  for(const d of [...train,...held])for(const [index,m] of d.markers.entries()){
    if(!m.narration)continue;
    const k=phraseKey(m.narration);
    if(train.includes(d))seen.add(k);
    if(!k||(m.scope??'reusable')!=='reusable')continue;
    if(held.includes(d))frequency.set(k,(frequency.get(k)??0)+1);
    const point={id:d.id,index:index+1,atMs:m.atMs},key=labelKey(m);
    const old=first.get(k);
    if(!old)first.set(k,{key,point});
    else if(old.key!==key&&!conflicts.has(k))conflicts.set(k,{first:old.point,other:point});
  }
  for(const pair of conflicts.values())issues.push({kind:'conflict',point:pair.first,other:pair.other});
  const control={correct:0,wrong:0,abstained:0},trial={...control};
  let duplicates=0,regressions=0,disputed=0;
  for(const d of held)for(const [index,m] of d.markers.entries()){
    if(!m.narration||(m.scope??'reusable')!=='reusable')continue;
    const text=m.narration,k=phraseKey(text);
    if(conflicts.has(k)){disputed++;continue;}
    // Exclude every copy so reordering two validation runs cannot change
    // how many independent runs contributed a scored cue.
    if(!k||seen.has(k)||frequency.get(k)!==1){duplicates++;continue;}
    cases.add(d.id);
    function classify(model:ReturnType<typeof trainLabels>,counts:typeof control){
      const found=model.classify(text);
      if(!found){counts.abstained++;return 0;}
      if(labelKey(found)===labelKey(m)){counts.correct++;return 1;}
      counts.wrong++;return -1;
    }
    const before=classify(baseline,control),after=classify(candidate,trial);
    if(before>after)regressions++;
    if(after<0||before>after)issues.push({kind:after<0?'wrong':'lost',point:{id:d.id,index:index+1,atMs:m.atMs}});
  }
  const total=trial.correct+trial.wrong+trial.abstained;
  const verdict=conflicts.size||regressions||trial.wrong?'regression':cases.size<2||total<4?'insufficient':
    trial.correct>control.correct?'review':'no-gain';
  const summary={verdict,heldOut:cases.size,total,duplicates,regressions,conflicts:conflicts.size,disputed,control,trial,activated:false,modelCalls:0};
  return {summary,issues};
}
export function evaluateLabels(teach:unknown[],validation:unknown[]){
  return inspectLabels(teach,validation).summary;
}

// Match only on the existing demonstration clock. No action, timing, role,
// scope, media reference or identity is inferred from a caption file.
type CueState='available'|'occupied'|'ambiguous'|'unmatched'|'outside';
type Placement={state:CueState;start:number;end:number;text:string;marker?:number};
export function planCaptions(demo:Demo,source:string,offsetMs=0){
  if(!Number.isSafeInteger(offsetMs)||Math.abs(offsetMs)>7200000)throw Error('Enter a whole millisecond offset within two hours.');
  if(!demo.markers.length||demo.markers.length>maxAnnotations||!Number.isSafeInteger(demo.durationMs)||
    demo.durationMs<1||demo.durationMs>7200000||demo.markers.some(m=>!Number.isSafeInteger(m.atMs)||m.atMs<0||m.atMs>demo.durationMs))
    throw Error('Open a demonstration with at least one timed moment.');
  const snapshot=structuredClone(demo);
  const rows=parseCaptions(source).map((cue):Placement=>{
    const start=cue.start+offsetMs,end=cue.end+offsetMs;
    const range={start,end,text:cue.text};
    if(start<0||end>demo.durationMs)return {...range,state:'outside'};
    const hits=snapshot.markers.flatMap(({atMs},i)=>atMs>=start&&
      (atMs<end||atMs===end&&end===demo.durationMs)?[i]:[]);
    if(hits.length!==1)return {...range,state:hits.length?'ambiguous':'unmatched'};
    const marker=hits[0];
    return {...range,marker,state:snapshot.markers[marker].narration?'occupied':'available'};
  });
  let used=false;
  function apply(current:Demo,chosen:number[]){
    if(used||JSON.stringify(current)!==JSON.stringify(snapshot))
      throw Error('The demonstration changed. Preview the captions again.');
    if(!Array.isArray(chosen)||!chosen.length||chosen.length>rows.length||new Set(chosen).size!==chosen.length||
       chosen.some(i=>!Number.isSafeInteger(i)||rows[i]?.state!=='available'))
      throw Error('Choose only unique matches with empty narration.');
    const next=structuredClone(snapshot);
    for(const i of chosen)next.markers[rows[i].marker!].narration=rows[i].text;
    used=true;
    return next;
  }
  return {rows:structuredClone(rows),apply};
}
