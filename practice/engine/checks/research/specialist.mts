// This worker parses one assigned JSON string. It never imports the source as code.
import {parentPort,workerData} from 'node:worker_threads';
import {createHash} from 'node:crypto';

type Job={project:string;text:string};
if(parentPort){
  const {project,text}=workerData as Job;
  const pkg=JSON.parse(text);
  const facts=[
    {pointer:'/name',value:pkg.name},
    {pointer:'/version',value:pkg.version}
  ];
  if(pkg.engines?.node!==undefined)
    facts.push({pointer:'/engines/node',value:pkg.engines.node});
  const pi=pkg.peerDependencies?.['@earendil-works/pi-coding-agent'];
  if(pi!==undefined)
    facts.push({pointer:'/peerDependencies/@earendil-works~1pi-coding-agent',value:pi});
  parentPort.postMessage({project,sha256:createHash('sha256').update(text).digest('hex'),facts});
}
