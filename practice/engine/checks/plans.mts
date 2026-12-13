const plans:Record<string,string[]>={quick:['routing','teaching']};
const prefix='Offline checks v1 / ';
export function plan(profile:string){
  if(!Object.hasOwn(plans,profile)) throw Error('The practice fixture accepts only quick checks');
  const steps=plans[profile];
  return {type:'create' as const,title:prefix+profile,limit:steps.length+2,
    tasks:steps.map(id=>({id,project:'verification',needs:id==='replay'?['portable']:[]}))};
}
