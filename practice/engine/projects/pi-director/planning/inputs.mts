// Practice-only inventory. The host verifies the installed package before
// execution. Reject missing, replaced, linked or edited exercise inputs.
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const expected:Record<string,string>={
  "checks/attention-cases.mts": "ca5c8ecc4da2fb73d950bc108187f3d83bcc517cd3d8fea35e8b774b4e01136f",
  "checks/attention-replay.mts": "fdb99b4f10703d0c698d9069d3eca979bb7544af362079193a85347d3500377c",
  "checks/attention.mts": "b41459902b8db5a104bf78124088a458b5ff4bb4ef5c876f42cf331259a18e98",
  "checks/improve/cli.mts": "f712e1ea6fa849a2ba6eccc5915f3dfa46409cef3495203cc5df76ede1d31bcb",
  "checks/improve/data.mts": "a647091e9cc21856c0aae7600aaf856a6cd113ac393773d63bf70de422a2c1c3",
  "checks/improve/experience.mts": "8384a94669d10e5a0a979df3a7210c2933b7e51788f1923d73139355ceb0f6e6",
  "checks/improve/feedback-proof.mts": "b8be2c70fb442cafce34b57e87d2bbdf0aeda57c6e7f17eda9b5ae6cdc84b4a2",
  "checks/improve/policy.mts": "add049f5231502e454ceda64df87b95d2345d3728d57e7438955b5b7ec3b3835",
  "checks/improve/registry.mts": "abae9523d5922835b08a75c7ee722b076765c7e187a6c180b13e10109c0181c3",
  "checks/migration/git.mts": "c63c6b554f6af64f77eb5d8466a4121f0177f6a71e2decd510343de893af27a6",
  "checks/migration/rehearse.mts": "9871a5a98fab240f6ab3af3c174a9852d9b18189183575775f4057e4ad0ca414",
  "checks/plans.mts": "dbdf01ec60d1e0cfdce08249ff20dd6dd0caca8efbf6fcfe2ab72a18347b857a",
  "checks/release-plan.mjs": "5acd61c266e6c9dc92f52101edd436bd6119a4167ef0142ce09c530aa975fcf4",
  "checks/release-plan.test.mjs": "45bd18c576d203b6592652d9aa4bc479ccafe1f392e41e6c3f33bc5894d59ec9",
  "checks/research/declaration.mts": "4d9a7d7a714fbbd6bf20402e414da9a1c52748eca17f826cfcc5c01dcb7853a7",
  "checks/research/engine.mts": "892b45af6b3ea506bc0228b3ffb0fa8c05b3526cf17c0c6a42e5514b2bbf0c2c",
  "checks/research/specialist.mts": "e7e6bb3e5f25faab74853736ae7523a83de1ca180d161cefb7258f38cbaba594",
  "checks/research/verify.mts": "b60276cf2c28f23574ec1b9d31d8f244e4f40f12e5a79a65381ba20e92b6091d",
  "checks/shadow.mts": "07647cb329be8b511fd4e33401d76229dc8b04135a86e7466c8ec7b32009a158",
  "checks/supervise.mts": "e568572637c97ffd0c9889bab937077cfc8615c1190cab48503ea9770d292c52",
  "experiments/teaching/demonstrations.json": "8d99d557c88532d9a6922fa29016dab39587cbfaba9d937814ef55f92e0e72d8",
  "experiments/teaching/recorder/captions.mts": "b1fefb34510f853f89a0b049a64e180f700d75d635077872250c23c11e1d8468",
  "experiments/teaching/recorder/workflow.mts": "ef912df22c25d6f100ba536c7d25a1bf15f9c664fd65d752246adc605b6a57d0",
  "experiments/teaching/rules.mts": "74292b25d4f3578170238c04b3dec44e84a09f04e0c990e180f63027dd1c7940",
  "experiments/teaching/tests.mts": "5eaac772d32db347b2be1592eb2d1e65b7a080b43e98740a3d448581350626cd",
  "projects/pi-computer/operator.mts": "358161e402da8fdac66a2601cf1c0c4998fef08695d25e03e47c7c0d94b4f3d8",
  "projects/pi-computer/rehearse.mts": "be9fe0d8f6307a43218942ac01b08dc39d206c59eed9c1c5e585cde271037d44",
  "projects/pi-computer/sequence.mts": "5324c10de4c9678d36d80fd9fa46cb03b3a80bfbacd0e328e01906c50b18c212",
  "projects/pi-director/director.mts": "759fcc0b3ea8ee463e24ee52e7766c0c278f2d8411f2f392d5c4351e099abd9d",
  "projects/pi-director/knowledge/store.mts": "a2dae2c84c1ac5f2b1bcff77d928c5097514c441a834019053b6b38ab7318caa",
  "projects/pi-director/knowledge/teaching.mts": "947ab365f0c241407152c22f4c4d27fea130f4656dde5a180d9c50762c09af2a",
  "projects/pi-director/planning/evidence.mts": "2644037eed0ae01cec64164c24a49b71ac158f236cead58b48b2a2af2b900044",
  "projects/pi-director/planning/portfolio.mts": "ce36ec383b2b842acee18d33b1fee9b5d639f01975153c95ccd588279b7acbd2",
  "projects/pi-director/planning/readiness.mts": "aecde54e4ac66a315fe418ef1fb196eb56bd43643ec7457fbc0b312cc12fa54a",
  "projects/pi-director/planning/standalone.mts": "b225d2dbca823700eafa034b49ec23c817d2c30465aebc81ad38f2653a4080b8",
  "projects/pi-director/planning/worker.mts": "b0bc712d484cfe059769fbf45742650d8896f7882624090ac274a89214c994c8",
  "release-groups.json": "993f28b06a17114358335eb4a712c20e41b100cecbd0010571a0a5c3ea9ec58b"
};
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
export function signature(research:boolean){
  if(research)throw Error('No external project checkouts in a practice exercise');
  const seen=new Set<string>();
  if(!lstatSync(root).isDirectory())throw Error('Missing practice directory');
  for(const [name,hash] of Object.entries(expected)){
    const parts=name.split('/');
    let dir=root;
    for(const part of parts.slice(0,-1)){
      dir=join(dir,part);
      if(seen.has(dir))continue;
      if(!lstatSync(dir).isDirectory())throw Error('Unsafe practice directory');
      seen.add(dir);
    }
    const path=join(root,name);
    if(!lstatSync(path).isFile()||digest(readFileSync(path,'utf8').replaceAll('\r\n','\n'))!==hash)
      throw Error('Practice input changed: '+name);
  }
  return digest(JSON.stringify(['practice-v1',process.version,process.platform,process.arch,expected]));
}
