// A passive projection. It never applies ledger commands, starts work or sends notifications.
import type {Director} from '../projects/pi-director/director.mts';

export type View=ReturnType<Director['status']>;
type Signal={level:'urgent'|'review'|'watch',code:string,title:string,detail:string,tasks:string[]};
export const timers={ack:5000,drain:30000,queue:30000,quiet:120000,deadline:30000} as const;
const idOK=(value:unknown)=>typeof value==='string'&&/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value);
const stamp=(n:number)=>Number.isSafeInteger(n)&&n>=0;

export function validView(s:View){
  return !!s&&idOK(s.id)&&Number.isSafeInteger(s.seq)&&s.seq>0&&s.publish===false&&
    Array.isArray(s.tasks)&&s.tasks.length>0&&s.tasks.length<=100&&s.tasks.every(t=>t&&idOK(t.id)&&Array.isArray(t.needs)&&
      ['waiting','running','passed','blocked','uncertain'].includes(t.stage))&&
    new Set(s.tasks.map(t=>t.id)).size===s.tasks.length&&
    ['running','ready','needs-approval','stopping','lease-expired','reconcile','blocked','review','budget-exhausted'].includes(s.state)&&
    (!s.lease||(idOK(s.lease.task)&&stamp(s.lease.until)))&&Number.isSafeInteger(s.remaining)&&s.remaining>=0;
}

// One priority per goal. A timer infers only a lack of *recorded* progress.
// Replays pass the event time twice, so silence between two rows cannot create an event label.
export function assess(s:View,at:number,now:number):Signal|undefined{
  if(!validView(s)||!stamp(at)||!stamp(now))throw Error('Invalid Director observation');
  const age=Math.max(0,now-at);
  const blocked=s.tasks.filter(t=>t.stage==='blocked').map(t=>t.id);
  const uncertain=s.tasks.filter(t=>t.stage==='uncertain').map(t=>t.id);
  const lease=s.lease;
  const signal=(level:Signal['level'],code:string,title:string,detail:string,tasks:string[]=[]):Signal=>
    ({level,code,title,detail,tasks});
  if(s.state==='reconcile'||uncertain.length)
    return signal('urgent','reconcile','Worker outcome unknown','Confirm the previous worker stopped and inspect its evidence before any retry.',uncertain);
  if(s.state==='lease-expired'||(lease&&now>=lease.until))
    return signal('urgent','expired','Worker lease expired','The worker may still be running. Check it before reconciliation. Avoid starting a duplicate.',lease?[lease.task]:[]);
  if(s.state==='budget-exhausted')
    return signal('urgent','budget','Check budget exhausted','Review the remaining tasks and the evidence before planning more work.',s.tasks.filter(t=>t.stage!=='passed').map(t=>t.id));
  if(s.state==='needs-approval'){
    if(blocked.length)return signal('review','inspect','Review the held result','Inspect blocked checks and the last instruction before deciding whether to retry.',blocked);
    const gate=s.tasks.find(t=>t.stage==='waiting'&&t.reviewBefore&&t.needs.every(id=>s.tasks.find(x=>x.id===id)?.stage==='passed'));
    if(gate)return signal('review','milestone','Review the evidence','Check the prerequisite logs before approving the decision. Release approval remains separate.',[gate.id]);
    if(s.steer)return signal('review','resume','Paused for your review','Review the latest instruction and settled work before resuming.');
    if(s.reuse&&!s.reuse.applied)return signal('review','reuse','Review proposed reuse','Check the proposed source receipts and the remaining work before approving this draft.');
    return signal('review','approval','Plan awaiting approval','Review the checks and available units before starting.');
  }
  if(s.state==='review')return;
  if(lease&&s.state==='stopping'&&s.steer?.state==='queued'&&age>=timers.ack)
    return signal('urgent','unacknowledged','Instruction still waiting','The worker has not acknowledged your instruction. Check progress before sending another.',[lease.task]);
  const near=lease&&now>at&&lease.until-now<=timers.deadline&&age>=Math.min(timers.deadline,(lease.until-at)/2);
  const slow=lease&&age>=timers.quiet;
  if(blocked.length||s.state==='blocked'){
    const active=!!lease||s.state==='ready';
    const delay=near?' The active lease is nearly over.':
      s.state==='ready'&&age>=timers.queue?' Other work has waited 30 seconds. Check whether a worker is servicing the queue.':
      s.state==='stopping'&&age>=timers.drain?' The active worker is still settling.':
      slow?' Also check the quiet worker.':'';
    const detail=!active?'Review the affected checks before planning a retry.':
      s.state==='stopping'?'Inspect the gap. New work is paused.':
      delay?'Inspect the gap now.':'Inspect the gap now. Independent work can continue.';
    return signal('review',active?'gap':'blocked',active?'A check is blocked':'Work is blocked',detail+delay,blocked);
  }
  if(near)return signal('watch','deadline','Worker lease ending soon','Check the active worker. Wait for a recorded outcome before considering a retry.',[lease.task]);
  if(lease&&s.state==='stopping'&&s.steer?.state==='received'&&age>=timers.drain)
    return signal('watch','draining','Waiting for the active check','The worker received your instruction. Allow it to settle before resuming.',[lease.task]);
  if(slow)return signal('watch','quiet','No recent worker update','No new ledger event for two minutes. A long check may still be progressing. Inspect the worker.',[lease.task]);
  if(s.state==='ready'&&age>=timers.queue)
    return signal('watch','unclaimed','Waiting for a worker','Approved work has waited 30 seconds. Check whether a worker is servicing this queue.');
  // This is a projection for one-unit checks. A reservation can still be refunded.
  const pending=s.tasks.filter(t=>t.stage==='waiting'&&
    !(!s.reuse?.applied&&s.reuse?.items.some(i=>i.id===t.id)));
  if(pending.length>s.remaining)
    return signal('watch','capacity','Remaining checks may exceed budget','At one unit each, '+pending.length+' waiting checks exceed the '+s.remaining+' available units. Reservations may be refunded.',pending.map(t=>t.id));
}
