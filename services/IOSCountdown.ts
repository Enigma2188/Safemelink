import AsyncStorage from '@react-native-async-storage/async-storage';
import { uuid } from 'expo-modules-core';
import { requireSupabaseClient } from '@/backend/supabaseClient';
import { getSOSSessionWithTimeout } from '@/services/SOSSessionTimeout';
import { isIOSWatchdogEnabled } from '@/services/IOSWatchdogGate';
import { isSOSOperationUUID } from '@/services/IOSCanonicalSOSContract';
import { IOSAccountSafetyBarrier } from '@/services/IOSAccountSafetyBarrier';

// Separate rollout. No automatic fallback to manual SOS after uncertain transport.
const pilot = false;
export const countdownEnabled=()=>pilot && isIOSWatchdogEnabled();
type State='UNKNOWN'|'ARMED'|'DUE'|'CANCELLED'|'ESCALATED'|'ABSORBED';
type Action='read'|'start'|'stop';
type Journal={id:string; issued:string; stopping:boolean};
const key=(owner:string)=>'sml:countdown:r11:'+owner;
let transport:{owner:string;id:string;controller:AbortController}|undefined;
const stopping=new Set<string>();
let queue=Promise.resolve();
function ordered<T>(run:()=>Promise<T>){
  const job=queue.then(run);
  queue=job.then(()=>undefined,()=>undefined);
  return job;
}
export function parseCountdown(value:unknown,id:string){
  const v=value as {state:State;request_id?:string;session_id?:string;sos_id?:string;operation_id?:string;deadline?:string;server_time?:string};
  if(!isSOSOperationUUID(id)||!v||!['UNKNOWN','ARMED','DUE','CANCELLED','ESCALATED','ABSORBED'].includes(v.state)||
    (v.request_id!==undefined&&v.request_id!==id))throw Error('Risposta countdown non valida');
  if(v.state==='UNKNOWN'||v.state==='CANCELLED')return {state:v.state,id,remaining:0};
  const ms=Date.parse(v.deadline??'')-Date.parse(v.server_time??'');
  if(v.request_id!==id||!isSOSOperationUUID(v.session_id??'')||!Number.isFinite(ms)||
    (v.state==='ARMED'&&(ms<=0||ms>10000))||(v.state==='DUE'&&ms>0)||
    (['ESCALATED','ABSORBED'].includes(v.state)&&!isSOSOperationUUID(v.operation_id??''))||
    (v.state==='ESCALATED'&&!isSOSOperationUUID(v.sos_id??'')))throw Error('Stato server discordante');
  return {state:v.state,id,remaining:v.state==='ARMED'?ms:0,sosId:v.sos_id,operationId:v.operation_id};
}
async function account(owner:string){
  if(!pilot||!isIOSWatchdogEnabled()||!owner)throw Error('Countdown sperimentale disattivato');
  const s=await getSOSSessionWithTimeout();
  if(s?.user.id!==owner)throw Error('Account cambiato');
  return s.access_token;
}
async function exchange(owner:string,j:Journal,action:Action){
  const token=await account(owner);
  if(action==='start')IOSAccountSafetyBarrier.assertLaunchAllowed(owner);
  if(action==='start' && Date.now()-Date.parse(j.issued)>4500)throw Error('Avvio scaduto');
  const controller=new AbortController();
  if((action==='start'||(action==='read'&&!j.stopping))&&stopping.has(owner+j.id))throw Error('Annullamento in corso');
  transport={owner,id:j.id,controller};
  const timer=setTimeout(()=>controller.abort(),6000);
  try{
    const {data,error}=await requireSupabaseClient().rpc('my_sos_countdown_r8',{
      p_request_id:j.id,p_action:action,...(action==='start'?{p_issued_at:j.issued}:{}),
    }).setHeader('Authorization','Bearer '+token).abortSignal(controller.signal);
    await account(owner);
    if(error)throw Error('Esito incerto');
    const result=parseCountdown(data,j.id);
    if(result.state==='CANCELLED')await AsyncStorage.removeItem(key(owner));
    return {...result,stopPending:j.stopping&&['UNKNOWN','ARMED','DUE'].includes(result.state)};
  }finally{clearTimeout(timer);transport=undefined;}
}
function request(owner:string,action:Action,expected?:string,prepared?:(id:string)=>void){
  return ordered(async()=>{
    await account(owner);
    const raw=await AsyncStorage.getItem(key(owner));
    let j:Journal;
    if(action==='start'){
      if(raw)throw Error('Riconciliare la richiesta precedente');
      j={id:uuid.v4(),issued:new Date().toISOString(),stopping:false};
    }else{
      if(!raw)return null;
      j=JSON.parse(raw);
      if(action==='stop'){
        if(!expected||expected!==j.id)throw Error('Richiesta superata');
        j.stopping=true;
      }
    }
    if(!isSOSOperationUUID(j.id)||typeof j.stopping!=='boolean'||!Number.isFinite(Date.parse(j.issued)))throw Error('Registro non valido');
    if(action!=='read')await AsyncStorage.setItem(key(owner),JSON.stringify(j));
    if(action==='start')prepared?.(j.id);
    try{return await exchange(owner,j,action);}
    catch(e){if(action==='read'||(action==='start'&&stopping.has(owner+j.id)))throw e;return exchange(owner,j,'read');}
  });
}
export const IOSCountdown={
  reconcile: (owner:string,adopt:(owner:string,operation:string)=>Promise<unknown>)=>ordered(async()=>{
    await account(owner);
    const raw=await AsyncStorage.getItem(key(owner));
    if(!raw)return null;
    const j:Journal=JSON.parse(raw);
    if(!isSOSOperationUUID(j.id))throw Error('Registro non valido');
    const result=await exchange(owner,j,'read');
    if(result.state==='ESCALATED'||result.state==='ABSORBED'){
      if(!result.operationId)throw Error('Operazione mancante');
      const active=await adopt(owner,result.operationId);
      await account(owner);
      if(active===null){
        await AsyncStorage.removeItem(key(owner));
        return null;
      }
    }
    return result;
  }),
  start:(owner:string,prepared?:(id:string)=>void)=>request(owner,'start',undefined,prepared),
  recover:(owner:string)=>request(owner,'read'),
  cancel:(owner:string,id:string)=>{
    const k=owner+id;
    if(stopping.has(k))return Promise.reject(Error('Annullamento in corso'));
    stopping.add(k);
    if(transport?.owner===owner&&transport.id===id)transport.controller.abort();
    return request(owner,'stop',id).finally(()=>stopping.delete(k));
  },
};
