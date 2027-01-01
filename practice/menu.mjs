import {execFile} from 'node:child_process';
import {readFileSync, mkdtempSync, rmSync, cpSync, lstatSync} from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {prepareDirectEvidence,buildDirectBrief} from './scout/direct-brief.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const version = JSON.parse(readFileSync(join(here,'..','package.json'),'utf8')).version;
const title = 'Principal '+version;
const actions = new Map([
  ['scout','Scout     Choose a citation'],
  ['lab','Computer  Review three simulated steps and attach captions'],
  ['check','Director  Rehearse all seven milestones with fictional data'],
  ['guide','Guide     Find the two offline pages'],
  ['status','Status    Check the version and practice limits'],
]);

async function scout(ui) {
  const line='The preview keeps the release on hold.';
  const url='https://manual.invalid/review';
  const evidence=prepareDirectEvidence({question:'Is publication approved?',scope:'Fictional release note',sourceUrls:[url]},
    [{url,passages:[{text:'Release note\n'+line}]}]);
  const options=['The preview is approved for publication.',line,'The preview keeps'];
  const pick=await ui.select('Source\n'+line+'\n\nWhich line can Scout cite exactly?',options);
  if(!options.includes(pick)) return ui.notify('Scout exercise cancelled. No evidence was saved.','info');
  const result=buildDirectBrief(evidence,JSON.stringify({extracts:[{sourceId:'p1-1',quote:pick}],gaps:[]}));
  const citation=result.brief.findings[0]?.citations?.[0];
  if(result.status==='complete' && citation?.start===2 && pick===line)
    ui.notify('Exact match on line 2. Scout verified the citation. Publication still needs separate approval.','info');
  else ui.notify('Citation withheld. Try /principal scout again and choose the complete source line.','warning');
}

// Node cannot strip TypeScript inside node_modules. Run a fresh copy outside
// the installation and discard it with the temporary exercise data.
function copyEngine(temp) {
  const folder=join(temp,'engine');
  cpSync(join(here,'engine'),folder,{recursive:true,filter:path=>{
    if(lstatSync(path).isSymbolicLink())throw Error('Unexpected symbolic link');
    return true;
  }});
  return folder;
}

async function lab(ui,dir) {
  const load=relative=>import(pathToFileURL(join(dir,relative)).href);
  const {Operator,paths,demonstration}=await load('projects/pi-computer/operator.mts');
  const {planCaptions}=await load('experiments/teaching/recorder/captions.mts');
  let screen='summary';
  const session=new Operator({surface:'lab',observe:async()=>screen,navigate:async action=>{
    const step=paths.lab.find(row=>row.from===screen && row.action===action);
    if(!step)throw Error('Unexpected simulation step');
    screen=step.to;
  }});
  try {
    for(let i=1;i<=3;i++){
      const step=await session.prepare();
      const yes=await ui.confirm('Practice step '+i+' of 3   ·   '+step.target,
        step.intent+'. Move from '+step.from+' to '+step.to+' in the simulation?');
      if(yes!==true)return ui.notify('Stopped at '+screen+'. No device was connected.','info');
      await session.approve(step.code);
    }
    const demo=demonstration(session);
    if(await ui.confirm('Teaching Studio','Attach three example captions to a copy using a fictional three-second timeline?')!==true)
      return ui.notify('Three steps verified. No captions were attached.','info');
    demo.durationMs=3000;
    demo.markers.forEach((marker,i)=>marker.atMs=i*1000+500);
    const text=['Check the release overview','Read the blocked checks','Go back to the summary'];
    const vtt='WEBVTT\n\n'+text.map((caption,i)=>'00:0'+i+'.000 --> 00:0'+(i+1)+'.000\n'+caption).join('\n\n');
    const result=planCaptions(demo,vtt).apply(demo,[0,1,2]);
    if(!result.markers.every((m,i)=>m.narration===text[i]))throw Error('Caption mismatch');
    ui.notify('Three simulated steps verified. Three captions matched.\n'+text.join('  →  ')+'\nNo media recorded. Nothing retained.','info');
  } finally { session.stop(); }
}

async function check(ui) {
  if(await ui.confirm('Run the seven local checks?','Uses temporary fictional projects, local Git and Node 24. Allow about a minute. No live provider or device.')!==true)
    return ui.notify('Rehearsal cancelled.','info');
  ui.notify('Running the seven checks. Leave this Pi session open.','info');
  const temp=mkdtempSync(join(tmpdir(),'principal-demo-'));
  try {
    const env={HOME:temp,USERPROFILE:temp,TEMP:temp,TMP:temp,TMPDIR:temp,PI_CODING_AGENT_DIR:join(temp,'agent'),
      GIT_ALLOW_PROTOCOL:'file',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(temp,'empty'),GIT_TERMINAL_PROMPT:'0'};
    for(const key of ['PATH','PATHEXT','SystemRoot','COMSPEC','WINDIR','SYSTEMDRIVE','LANG'])if(process.env[key])env[key]=process.env[key];
    const cwd=copyEngine(temp);
    const {stdout}=await promisify(execFile)(process.execPath,['projects/pi-director/planning/standalone.mts'],
      {cwd,env,windowsHide:true,timeout:240000,maxBuffer:1024*1024});
    const r=JSON.parse(stdout),e=r.evidence;
    if(r.kind!=='standalone-v1'||r.synthetic!==true||r.publish!==false||r.release!=='hold'||r.deviceActions!==0||
      r.recordedMedia!==false||r.modelCalls!==0||!e.planning.historyPreserved||!e.research.revoked||!e.memory.withdrawalHeld||
      !e.learning.vetoed||!e.computer.staleApprovalBlocked||!e.teaching.uncertainWithheld||!e.migration.changedTagRejected)
      throw Error('Unverified result');
    ui.notify(['7/7 fictional checks passed. This rehearsal grants no production approval.',
      'Planning resumed after restart. Memory respected withdrawal.',
      'Research verified '+e.research.facts+' facts. Learning rejected a regression.',
      'Computer verified '+e.computer.moves+' simulated moves. Teaching withheld uncertain steps.',
      'Migration checked '+e.migration.packages+' fictional packages.'].join('\n'),'info');
  } finally { rmSync(temp,{force:true,recursive:true,maxRetries:3}); }
}

let busy=false;
export async function openPractice(args,ctx) {
  const ui=ctx.ui;
  if(busy)return ui.notify('A Principal exercise is already running.','warning');
  busy=true;
  try {
    let key=args.trim().toLowerCase();
    if(!key){
      const offered=[...actions].filter(([name])=>!ctx.missing?.includes(name)).map(([,label])=>label);
      const picked=await ui.select(title+'   /   Practice with fictional data',[...offered,'Exit']);
      key=[...actions].find(([,label])=>label===picked)?.[0];
      if(!key)return;
    }
    if(key==='scout')return await scout(ui);
    if(key==='guide')return ui.notify('Open this local file in a browser for Computer and Teaching Studio.\n'+join(here,'pages','Start-here.html'),'info');
    if(key==='status')return ui.notify(title+'\nThese exercises use fictional inputs. Ordinary prompts still use your Pi settings. No production approval.','info');
    if(key!=='lab' && key!=='check')return ui.notify('Use /principal or choose scout, lab, check, guide or status.','warning');
    if(process.versions.bun || Number(process.versions.node.split('.')[0])<24)
      return ui.notify('Run Pi with Node 24 or newer for this exercise. Scout and the guide can run separately.','warning');
    if(key==='check')return await check(ui);
    const temp=mkdtempSync(join(tmpdir(),'principal-lab-'));
    try { await lab(ui,copyEngine(temp)); }
    finally { rmSync(temp,{force:true,recursive:true,maxRetries:3}); }
  } finally { busy=false; }
}
