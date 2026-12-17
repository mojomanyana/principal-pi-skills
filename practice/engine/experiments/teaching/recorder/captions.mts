// A local nearest-neighbour text classifier. The only possible suggestions are
// labels observed in at least two reviewed examples. No external model or storage.
import {maxAnnotations,parseDemo,type Demo,type Mark} from './workflow.mts';
export type Cue={start:number;end:number;text:string};
type Label=Pick<Mark,'action'|'target'|'intent'>;
const labelOf=({action,target,intent}:Label)=>({action,target,intent});
const labelKey=(m:Label)=>JSON.stringify(labelOf(m));
export const captionLimit=256*1024;
export function parseCaptions(source:string):Cue[]{
  if(typeof source!=='string'||source.length>captionLimit)throw Error('Use at most 256 KiB of plain WebVTT text.');
  const blocks=source.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim().split(/\n[ \t]*\n+/);
  if(blocks.shift()!=='WEBVTT'||!blocks.length||blocks.length>maxAnnotations)
    throw Error('Use a WEBVTT header, a blank line and 1 to 160 plain cues.');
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
    if(start<last||end<=start||end>7200000||!text||text.length>500||/[<>\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(text))
      throw Error('Check cue '+(i+1)+'. Use non-overlapping plain text within two hours and up to 500 characters per cue.');
    last=end;
    return {start,end,text};
  });
}
function words(s:string){
  return new Set((s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]).filter(w=>w.length>1));
}
const phraseKey=(s:string)=>[...words(s)].sort().join(' ');
function leaveProcess(text:string){
  return /^(?:ostavi(?:te)?|остави(?:те)?)\s+\p{L}+(?:\s+\p{L}+){0,8}\s+(?:da|да)\s+(?:(?:se|се)\s+)?(\p{L}{3,})(?!\p{L})/u
    .exec(text.normalize('NFKC').toLowerCase().trim())?.[1];
}
// The same exclusion applies when fitting narration and when predicting.
// Tokens alone cannot distinguish an instruction from a prohibition. Reject
// controls that could split a word and recognize common caption spellings
// of negation in English and Serbian. This is a conservative text heuristic.
function excludedNarration(text:string){
  if(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text))return true;
  const phrase=text.normalize('NFKC').toLowerCase().replace(/[\u2018\u2019\u02bc]/gu,"'");
  if(/\b(?:[a-z]*n[ ']+t|(?:do|does|did|should|could|would|must|will|wo|have|has|had|is|are|was|were|ca|can|need|might|sha|ai)n[ ']*t)\b/u.test(phrase))return true;
  // An alternative also leaves the requested action undecided. Match whole
  // Unicode tokens so words like "order" and "tačno" stay intact.
  // In Serbian an affirmative main clause may end in a result condition
  // ("until it becomes ..."). Only remove the aspect marker inside that
  // narrow construction. Negations in the main clause still veto the cue.
  const lexical=phrase.replace(/(\p{L}+\s+\p{L}+\s+(?:dok|док)\s+(?:\p{L}+\s+){0,2})(?:ne|не)\s+(?=(?:postan(?:e|u|emo)|dobije(?:š|s|mo|te)?|постан(?:е|у|емо)|добије(?:ш|мо|те)?)\s+\p{L})/u,'$1');
  const tokens:string[]=lexical.match(/[\p{L}\p{M}\p{N}]+/gu)??[];
  if(/\bkeep\b.*\b(?:out\s+of|away\s+from|off)\b/u.test(phrase))return true;
  // A reported condition is not an imperative. Preserve requests with
  // their own leading verb and the separate observational question gate.
  if(/^(?:the|a|an|our|my|this|that|these|those|it|they)\s+[^,;!?]*\b(?:is|are|was|were|has|have|seems?|appears?)\s+/u.test(phrase.trim()))return true;
  if(/\b(?:never\s+mind|scratch\s+that|on\s+second\s+thought|actually)\b/u.test(phrase))return true;
  // A Serbian leave-to-do construction has an explicit object and an
  // affirmative subordinate predicate. All other holds remain excluded.
  if(tokens.some(w=>/^(?:ostavi(?:te)?|остави(?:те)?)$/u.test(w))&&!leaveProcess(phrase))return true;
  // "Leave" is normally a hold. A placement request also needs a
  // destination and an independently reviewed use of that verb.
  if(tokens.includes('leave')&&(!/\bleave\b.+\b(?:on|at|by|with)\s+\p{L}/u.test(phrase)||
      /\b(?:alone|empty|unchanged|as\s+is|until|later|now|un\w+)\b/u.test(phrase)))return true;
  return tokens.some(w=>
    /^(?:no|never|not|without|cannot|skip|except|avoid|cancel|stop|refrain|ignore|omit|disregard|or|but|instead|however|unless|then|wait|postpone)$/u.test(w)||
    /^(?:ne|nema|nije|nikad(?:a)?|bez|ili|ali|umesto|nego|zatim|pa|ipak|međutim|zapravo|(?:nemoj|presko[cč]i|zanemari|izostavi|odustani|ignori[sš]i|otka[zž]i|zaustavi|sa[cč]ekaj)(?:te)?)$/u.test(w)||
    /^(?:не|нема|није|никад(?:а)?|без|или|али|уместо|него|затим|па|ипак|међутим|заправо|(?:немој|прескочи|занемари|изостави|одустани|игнориши|откажи|заустави|сачекај)(?:те)?)$/u.test(w));
}
// Only an explicit quantity or location question can supply one implied
// verb. Never use that verb to choose between competing labels.
function questionVerb(text:string){
  const phrase=text.normalize('NFKC').toLowerCase().trimStart();
  if(/^how\s+many\s/u.test(phrase))return 'count';
  if(/^where\s+(?:is|are)\s/u.test(phrase))return 'find';
  if(/^koliko\s/u.test(phrase))return 'prebroj';
  if(/^колико\s/u.test(phrase))return 'преброј';
  if(/^gde\s+(?:je|su)\s/u.test(phrase))return 'pronađi';
  if(/^где\s+(?:је|су)\s/u.test(phrase))return 'пронађи';
}
// A limited second view of Serbian narration. Keep the literal tokens for
// conflict checks and ranking. Fold one final case vowel on longer words
// only, preserving the rest of the stem and the original script.
function subjectWords(tokens:Set<string>,text:string){
  const stems=new Set<string>();
  // Single-letter prepositions are language hints, never literal matches.
  let serbian=/(?:^|\s)[uoуо]\s+\p{L}/iu.test(text);
  for(const word of tokens){
    if(/[čćđšž\p{Script=Cyrillic}]/u.test(word))serbian=true;
    if(/^(?:na|za|od|iz|sa|po|je|su|ima|sve|ovaj|ova|ovo|koji|koja|koje|koliko|molim|te|на|за|од|из|са|по|је|су|има|све|овај|ова|ово|који|која|које|колико|молим|те)$/u.test(word)){
      serbian=true;
      continue;
    }
    if(/^\p{L}{4,}$/u.test(word))
      stems.add(word.length>=6?word.replace(/[aeiouаеиоу]$/u,''):word);
  }
  return serbian&&stems.size>=3?stems:undefined;
}
function overlap(a:Set<string>,b:Set<string>){
  let count=0;
  for(const word of a)if(b.has(word))count++;
  return count;
}
// A repeated quantity and unit are a poor substitute for the item being
// measured. Preserve the word order here, unlike the similarity vectors.
function measures(text:string){
  const tokens=Array.from(text.normalize('NFKC').toLowerCase().replace(/[а-яђјљњћџ]/gu,
    ch=>latin[cyrillic.indexOf(ch)]??ch).matchAll(/[\p{L}\p{N}]+/gu),m=>m[0]);
  const result=new Map<string,Set<string>>();
  for(let i=0;i+2<tokens.length;i++){
    if(!/^(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|jedan|jedna|jedno|dva|dve|tri|četiri|pet|šest|sedam|osam|devet|deset)$/u.test(tokens[i]))continue;
    const key=tokens[i]+' '+tokens[i+1];
    if(!result.has(key))result.set(key,contentWords(tokens.slice(i+2).join(' ')));
  }
  return result;
}
// A separate, conservative content view. These keys never replace the
// original text or the literal conflict and duplicate checks.
const cyrillic='абвгдђежзијклљмнњопрстћуфхцчџш';
const latin='a b v g d đ e ž z i j k l lj m n nj o p r s t ć u f h c č dž š'.split(' ');
function contentWords(text:string){
  const source=text.toLowerCase().normalize('NFKC');
  const normalized=source.replace(/[а-яђјљњћџ]/gu,ch=>latin[cyrillic.indexOf(ch)]??ch);
  const tokens:string[]=normalized.match(/[\p{L}\p{N}]+/gu)??[];
  const sr=/[čćđšž\p{Script=Cyrillic}]/u.test(source)||tokens.some(w=>
    /^(?:u|na|za|od|sa|mi|da|je|se|su|li|ima|iz|kao|što|sve|molim|ovaj|ovu|ovom)$/u.test(w));
  const keys=new Set<string>();
  for(const word of tokens){
    if(/\p{N}/u.test(word)){keys.add(word);continue;}
    if(word.length<3||/^(?:the|and|for|was|are|from|with|into|our|your|those|these|they|there|them|that|this|each|every|please|could|would|can|you|all|some|any|molim|ovaj|ovo|ona|oni|one|ovom|onu|ovih|koji|koje|koja|sve|oko|još|uvek|dok|hajde|možeš|bude)$/u.test(word))continue;
    // Use an explicit distinction for opposite directions. Agreement on
    // a device or object alone is never evidence for reversing its state.
    if(/^(?:raise|higher|increase|podigni(?:te)?|povisi(?:te)?|više|naviše)$/u.test(word))keys.add('+height');
    else if(/^(?:lower|decrease|spusti(?:te)?|snizi(?:te)?|niže|naniže)$/u.test(word))keys.add('-height');
    else if(/^(?:add|insert|dodaj(?:te)?|ubaci(?:te)?)$/u.test(word))keys.add('+amount');
    else if(/^(?:remove|subtract|oduzmi(?:te)?|ukloni(?:te)?|ispusti(?:te)?)$/u.test(word))keys.add('-amount');
    else if(sr&&word.length>=4){
      // Serbian cases and adjective forms. Only compare stems of three
      // letters or more. Keep spelling differences outside regular endings.
      const stem=word.replace(/naca$/u,'nc').replace(/(?:ost|ima|ama|og|om|im|ih|[aeiou])$/u,'');
      keys.add(stem.length>=3?stem:word);
    }else if(!sr&&word.length>=5){
      const stem=word.replace(/(?:ing|ed|(?<!s)s)$/u,'');
      keys.add(stem.length>=3?stem:word);
    }else keys.add(word);
  }
  return keys;
}
function incompatible(query:Set<string>,known:Set<string>){
  // An explicit identifier, a contrastive prefix or a changed relation can
  // invalidate an otherwise strong match. Never infer a substitution.
  for(const term of query){
    if(known.has(term))continue;
    if(/\p{N}/u.test(term)&&[...known].some(w=>/\p{N}/u.test(w)))return true;
    const bare=term.replace(/^(?:sub|non|un|pod|nad|ne)(?=\p{L}{4,}$)/u,'');
    if(bare!==term&&known.has(bare)||known.has('ne'+term)||known.has('un'+term))return true;
  }
  return [['+height','-height'],['+amount','-amount'],['hot','cold'],['enable','disable'],
    ['iznad','ispod'],['above','below'],['over','under'],['before','after'],['pre','posle'],
    ['open','close'],['start','stop'],['left','right']].some(([a,b])=>
      query.has(a)&&known.has(b)&&!known.has(a)||query.has(b)&&known.has(a)&&!known.has(b));
}
// A familiar object is not evidence for a different consequential action.
// Compare the verb itself, before stemming, against the reviewed language.
function operations(text:string){
  const phrase=text.normalize('NFKC').toLowerCase().replace(/[а-яђјљњћџ]/gu,ch=>latin[cyrillic.indexOf(ch)]??ch);
  const result=new Set([...words(phrase)].filter(w=>
    /^(?:leave|remove|unpublish|retract|withdraw|delete|erase|drop|overwrite|replace|send|share|publish|submit|upload|download|forward|discard|disable|enable|deactivate|activate|disconnect|uninstall|purchase|pay|cancel)$/u.test(w)||
    /^(?:skini|obriši|izbriši|zameni|prepiši|pošalji|podeli|objavi|prosledi|preuzmi|isključi|uključi|izvadi|ukini|plati|kupi)(?:te)?$/u.test(w)));
  if(/\b(?:turn|switch|shut|take)\b.*\boff\b/u.test(phrase))result.add('off');
  return result;
}
// A yes/no status question is not a request to perform a change. It can
// support an explicitly observational task, except when asking about a
// previous completion. Polite requests beginning "could you" are distinct.
function statusOnly(text:string,action:string){
  const phrase=text.normalize('NFKC').toLowerCase().replace(/^[^\p{L}]+/u,'');
  if(!/^(?:(?:is|are|am|was|were|did|does|has|have|had|should|might|must|jel|je\s+l[i'’]|(?:da|jesu)\s+li|јел|је\s+л[и'’]|(?:да|јесу)\s+ли)\s|do\s+.*\?$)/u.test(phrase))return false;
  if(/(?:^|\s)(?:already|done|completed|finished|već|vec|већ)(?:\s|[?.!]|$)/u.test(phrase))return true;
  return !/^(?:check|inspect|assess|verify|observe|evaluate|review)(?:[-_ ]|$)/u.test(action.toLowerCase());
}
// If an operation appears in only one narration, require an explicit
// matching action in the reviewed label. These bilingual pairs are never
// used for similarity scores or to generate a new label.
const actionNames=new Map([
  ['obriši','delete'],['izbriši','delete'],['zameni','replace'],['prepiši','transcribe'],
  ['pošalji','send'],['podeli','share'],['objavi','publish'],['prosledi','forward'],
  ['preuzmi','download'],['isključi','disable'],['uključi','enable'],['plati','pay'],['kupi','purchase']
]);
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
  type Vector={literal:Set<string>;subject?:Set<string>;firstWord?:string;content?:Set<string>;operations?:Set<string>;amounts?:ReturnType<typeof measures>};
  const groups=new Map<string,{label:Label;rows:Map<string,Vector[]>}>();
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
    // The first vector contains the label. Only later vectors contain speech.
    if(!group.rows.has(d.id))group.rows.set(d.id,[{literal:words([m.action,m.target,m.intent].join(' '))}]);
  }
  // Fit spoken vectors in a second pass once conflicting mappings are known.
  if(withSpeech)for(const d of training)for(const m of d.markers){
    if(m.narration&&(m.scope??'reusable')==='reusable'&&!excludedNarration(m.narration)&&!ambiguous.has(phraseKey(m.narration))){
      const literal=words(m.narration);
      groups.get(labelKey(m))!.rows.get(d.id)!.push({
        literal,subject:subjectWords(literal,m.narration),firstWord:literal.values().next().value,
        content:contentWords(m.narration),operations:operations(m.narration),amounts:measures(m.narration)
      });
    }
  }
  // Learn terms that distinguish a label across independent recordings.
  // Count a term only once per demonstration, and never pool single
  // occurrences from two unrelated labels as evidence for either label.
  const frequency=new Map<string,number>();
  const observed=[...groups.values()].map(group=>{
    const spoken=[...group.rows.values()].map(row=>row.flatMap(v=>v.content?[v.content]:[]));
    const counts=new Map<string,number>();
    for(const row of spoken){
      const distinct=new Set(row.flatMap(set=>[...set]));
      for(const term of distinct)counts.set(term,(counts.get(term)??0)+1);
    }
    for(const term of counts.keys())frequency.set(term,(frequency.get(term)??0)+1);
    const {action,target,intent}=group.label;
    const measured=new Map<string,Set<string>>();
    const previous=new Map<string,Set<string>>();
    for(const row of group.rows.values()){
      const terms=new Map<string,Set<string>>();
      for(const vector of row)for(const [key,values] of vector.amounts??[]){
        if(!terms.has(key))terms.set(key,new Set());
        for(const value of values)terms.get(key)!.add(value);
      }
      for(const [key,values] of terms){
        if(!previous.has(key))previous.set(key,new Set());
        for(const value of values){
          if(previous.get(key)!.has(value)){
            if(!measured.has(key))measured.set(key,new Set());
            measured.get(key)!.add(value);
          }
          previous.get(key)!.add(value);
        }
      }
    }
    const known=new Set([...counts.keys(),...contentWords([action,target,intent].join(' '))]);
    const allowed=operations([action,intent].join(' '));
    const used=new Set<string>();
    for(const row of group.rows.values()){
      const perDemo=new Set(row.flatMap(v=>[...v.operations??[]]));
      for(const op of perDemo){
        if(used.has(op)||actionNames.get(op)===action.toLowerCase().split(/[-_ ]/)[0])allowed.add(op);
        used.add(op);
      }
    }
    return {...group,spoken,counts,known,allowed,measured,target:contentWords(target)};
  });
  const usable=observed.filter(g=>g.rows.size>=2).map(g=>{
    const anchor=new Set([...g.counts].filter(([word,count])=>count>=2&&frequency.get(word)===1).map(([word])=>word));
    const recurring=new Set([...g.counts].filter(([,count])=>count>=2).map(([word])=>word));
    return {...g,anchor,recurring};
  });
  // Require two distinct demonstrations to support the result, even when
  // one example repeats a label. Conflicting and weak evidence abstain.
  function classify(text:string):Label|undefined{
    if(!text||text.length>500||excludedNarration(text))return;
    if(ambiguous.has(phraseKey(text)))return;
    const query=words(text);
    if(query.size<2)return;
    const verb=questionVerb(text);
    const subject=subjectWords(query,text);
    const content=contentWords(text);
    // A longer second instruction may dominate a single pooled score.
    // A clause supporting a different reviewed label vetoes the suggestion.
    // Two objects belonging to one label may still be joined by "and".
    const parts=text.normalize('NFKC').toLowerCase().split(/\s+(?:and|i|и|pa|па)\s+|[&;,.!?]+/u);
    const clauses=parts.map(words).filter(part=>part.size>=2);
    const verbs=new Set(parts.map(part=>[...words(part)].find(w=>
      !/^(?:please|kindly|could|you|would|can|molim|te|молим|те)$/u.test(w))));
    const ranked=usable.map(({label,rows,known,target,spoken,anchor,recurring,allowed,measured})=>{
      let clauseMatch=false;
      const implied:number[]=[],scores:number[]=[],subjects:number[]=[];
      for(const row of rows.values()){
        let support=0,direct=0,inflected=0;
        for(const {literal:vector,subject:known,firstWord} of row){
          let shared=0,anchors=0;
          for(const word of query)if(vector.has(word)){
            shared++;
            if(word.length>=4)anchors++;
          }
          if(shared<2)continue;
          direct=Math.max(direct,shared/Math.sqrt(vector.size*query.size));
          if(clauses.length>1&&!clauseMatch)clauseMatch=clauses.some(part=>{
            const common=overlap(part,vector);
            return common>=2&&common/Math.sqrt(part.size*vector.size)>=0.55;
          });
          // Two literal matches including a longer word must be present
          // before evaluating stems. Label text alone cannot supply them.
          if(subject&&known&&anchors>=1){
            const common=overlap(subject,known);
            if(common>=3)inflected=Math.max(inflected,common/Math.sqrt(known.size*subject.size));
          }
          // Keep the literal words. Require three matches, including two
          // longer words, before crediting a verb from reviewed narration.
          if(verb&&!query.has(verb)&&firstWord===verb&&shared>=3&&anchors>=2)
            support=Math.max(support,(shared+1)/Math.sqrt(vector.size*(query.size+1)));
        }
        scores.push(direct);implied.push(support);subjects.push(inflected);
      }
      // A paraphrase must contain the same pair of discriminating terms
      // in two recordings, or the entire multi-word target and at least
      // two matching content words from each of two recordings.
      const complete=target.size>=2&&overlap(content,target)===target.size;
      const hits=overlap(content,anchor);
      let evidence=0;
      if(withSpeech&&!verb&&content.size>=3){
        if(hits>=2&&hits>=0.75*anchor.size){
          const matched=new Set([...anchor].filter(term=>content.has(term)));
          if(spoken.filter(row=>row.some(v=>overlap(v,matched)===hits)).length>=2)
            evidence=hits/Math.sqrt(anchor.size*content.size);
        }
        // Shared topic words are only useful when a distinctive recurring
        // term is also present, every recurring term agrees in two examples
        // and one of those examples has a strong full-content match.
        if(anchor.size===1&&hits===1&&recurring.size>=2&&overlap(content,recurring)===recurring.size){
          const agreeing=spoken.map(row=>row.filter(v=>overlap(v,recurring)===recurring.size)).filter(row=>row.length);
          if(agreeing.length>=2&&agreeing.some(row=>row.some(v=>{
            const common=overlap(content,v);
            return common>=3&&common/Math.sqrt(content.size*v.size)>=0.75;
          })))evidence=Math.sqrt(recurring.size/content.size);
        }
        // A target alone does not establish an action or destination.
        // Require at least one reviewed detail beyond its literal name.
        if(complete&&spoken.some(row=>row.some(v=>[...v].some(t=>content.has(t)&&!target.has(t))))&&
          spoken.filter(row=>row.some(v=>overlap(content,v)>=2&&overlap(target,v)>=1)).length>=2)
          evidence=Math.max(evidence,Math.sqrt(target.size/content.size));
      }
      return {label,clauseMatch,known,target,complete,hits,evidence,allowed,measured,recurring,score:scores.sort((a,b)=>b-a)[1],
        support:Math.max(implied.sort((a,b)=>b-a)[1],subjects.sort((a,b)=>b-a)[1])};
    }).sort((a,b)=>b.score-a.score);
    const strength=(row:typeof ranked[number])=>Math.max(row.score,row.support,row.evidence);
    if(!ranked.length)return;
    const literal=ranked[0];
    const best=ranked.slice().sort((a,b)=>strength(b)-strength(a))[0];
    if(strength(best)<0.55||incompatible(content,best.known)||statusOnly(text,best.label.action))return;
    const processVerb=leaveProcess(text);
    if(processVerb&&!overlap(contentWords('da '+processVerb),best.recurring))return;
    for(const [key,terms] of measures(text)){
      const expected=best.measured.get(key);
      if(terms.size&&expected&&!overlap(content,expected))return;
    }
    for(const action of operations(text)){
      if(!best.allowed.has(action))return;
      if(/^(?:remove|unpublish|withdraw|retract|delete)$/u.test(action)&&/^publish(?:[-_ ]|$)/iu.test(best.label.action))return;
    }
    // A partial multi-word target with a different head noun can change
    // what is being acted on, even if the verb and modifiers all match.
    const target=[...best.target];
    if(target.length>=3&&!content.has(target.at(-1)!)&&target.slice(0,-1).every(w=>content.has(w)))return;
    // A distinct literal winner or a strong literal tie cannot be
    // overturned by the extra comparison.
    if(literal.score>0&&literal!==best)return;
    if(best.evidence<0.55&&best.score-(ranked[1]?.score??0)<0.15)return;
    for(const other of ranked){
      if(other===best)continue;
      if(other.clauseMatch||strength(best)-strength(other)<0.15)return;
      if(other.score>0&&best.score===other.score)return;
      if(other.hits>=2||best.score-other.score<0.15&&(other.score>=0.55||other.hits>0))return;
      if(other.label.action!==best.label.action&&verbs.has(other.label.action.toLowerCase()))return;
      const action=best.label.action.toLowerCase().split(/[-_ ]/)[0];
      const alternative=other.label.action.toLowerCase().split(/[-_ ]/)[0];
      if(action!==alternative&&verbs.has(action)&&verbs.has(alternative))return;
      if(other.complete&&(!best.complete||overlap(best.target,other.target)!==other.target.size)){
        // One shared object may be described by two nested noun phrases.
        // Require an explicit leading verb, a full literal match for the
        // winning task and no competing verb, clause or distinctive term.
        if(!best.complete||!overlap(best.target,other.target)||clauses.length!==1||
          !verbs.has(action)||query.has(alternative)||other.hits||best.score<0.55||best.score-other.score<0.15)return;
      }
    }
    return {...best.label};
  }
  return {classify,labels:usable.length,goal:training[0].goal};
}
// Review only. The caption itself stays in the private narration field.
// An unknown cue has blank labels and must be edited or removed before use.
export function captionDraft(cues:Cue[],id:string,goal:string,examples:Demo[]){
  const model=examples.length>=2?trainLabels(examples):undefined;
  if(!goal.trim()||goal.length>200||model&&goal.trim()!==model.goal.trim())
    throw Error('Enter the same goal as the Teach examples.');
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
