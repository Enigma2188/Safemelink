import { AppState, Platform } from 'react-native';
import * as Location from 'expo-location';
import * as Tasks from 'expo-task-manager';
import { getSOSSessionWithTimeout } from '@/services/SOSSessionTimeout';
import { SOSNetworkPresenceRepository } from '@/backend/repositories/SOSNetworkPresenceRepository';
import { requireSupabaseClient } from '@/backend/supabaseClient';

const name='SML_IOS_NEARBY_R10'; // Retain the native registration name for upgrades.
const durations=[30,60,120];
type Fix=Location.LocationObject;
type Trial={
  owner:string; duration:number; start:number; last:number; attempted:number; busy:boolean; running:boolean;
  failed:boolean; latest?:Fix;
};
let trial:Trial|null=null;
let sending:AbortController|null=null;
let queue=Promise.resolve();
let version=0;
let uncertain=false;
let ended:{owner:string; reason:string}|undefined;
const listeners=new Set<()=>void>();
function notify(){
  version++;
  listeners.forEach(f=>f());
}
export const nearbyStore={
  subscribe(f:()=>void){listeners.add(f);return ()=>{listeners.delete(f);};},
  get:()=>version,
};
function order(fn:()=>Promise<void>){
  const job=queue.then(fn);
  queue=job.catch(()=>undefined);
  return job;
}
async function halt(){
  try{
    if(await Tasks.isAvailableAsync() && await Location.hasStartedLocationUpdatesAsync(name)){
      await Location.stopLocationUpdatesAsync(name);
      if(await Location.hasStartedLocationUpdatesAsync(name))throw Error('GPS');
    }
    uncertain=false;
  }catch(e){uncertain=true;throw e;}
  finally{notify();}
}
function stop(reason:string){
  if(Platform.OS!=='ios')return Promise.resolve();
  if(trial)ended={owner:trial.owner,reason};
  trial=null;
  sending?.abort();
  notify();
  return order(halt);
}
export function stopNearby(){return stop('Prova GPS terminata.');}
export function nearbyState(owner:string){
  return trial?.owner===owner?{
    running:trial.running,last:trial.last,failed:trial.failed,until:trial.start+trial.duration,
  }:null;
}
export function nearbyMessage(owner:string){
  if(uncertain)return 'Arresto GPS non confermato. Controlla le autorizzazioni di iPhone.';
  return ended?.owner===owner?ended.reason:'';
}
export const nearbyStopUnconfirmed=()=>uncertain;
const expired=(c:Trial)=>Date.now()<c.start || Date.now()>=c.start+c.duration;
const always=(p:Location.LocationPermissionResponse)=>p.granted && (!p.ios || p.ios.scope==='always');
function active(c:Trial){
  return c===trial && c.running && !expired(c) && AppState.currentState==='background';
}
async function allowed(c:Trial){
  if(trial!==c || !always(await Location.getBackgroundPermissionsAsync()) ||
     trial!==c || !await Location.hasServicesEnabledAsync() || trial!==c ||
     !await SOSNetworkPresenceRepository.getPreference())return null;
  const session=await getSOSSessionWithTimeout();
  return trial===c && session?.user.id===c.owner && session.access_token ? session : null;
}
function endIfCurrent(c:Trial,reason:string){
  if(c===trial)return stop(reason).catch(()=>undefined);
}
export function expireNearby(){
  if(trial && expired(trial))void endIfCurrent(trial,'Tempo della prova terminato. Riattiva se vuoi continuare.');
}
export async function resumeNearby(){
  const c=trial;
  if(!c || !c.running)return;
  c.latest=undefined;
  sending?.abort();
  if(expired(c))return expireNearby();
  try{
    if(!await Location.hasStartedLocationUpdatesAsync(name) || !await allowed(c))
      await endIfCurrent(c,'Prova fermata. Verifica rete, posizione e permessi.');
  }catch{
    await endIfCurrent(c,'Consenso non verificabile. Prova GPS fermata.');
  }
}
export function startNearby(owner:string,minutes=60){
  if(!durations.includes(minutes))return Promise.reject(Error());
  if(Platform.OS!=='ios'||!owner||trial||AppState.currentState!=='active')return Promise.reject(Error());
  const current:Trial={owner,duration:minutes*60000,start:Date.now(),last:0,attempted:0,busy:false,running:false,failed:false};
  trial=current;
  ended=undefined;
  notify();
  return order(async()=>{
    try{
      await halt();
      if(trial!==current || (await getSOSSessionWithTimeout())?.user.id!==owner ||
        !await SOSNetworkPresenceRepository.getPreference() || trial!==current ||
        !await Tasks.isAvailableAsync() || !await Location.hasServicesEnabledAsync() ||
        trial!==current || AppState.currentState!=='active')throw Error();
      const p=await Location.requestBackgroundPermissionsAsync();
      if(!always(p) || !await allowed(current) || trial!==current || AppState.currentState!=='active')throw Error();
      current.start=Date.now();
      await Location.startLocationUpdatesAsync(name,{accuracy:Location.Accuracy.Balanced,
        distanceInterval:100,pausesUpdatesAutomatically:true,showsBackgroundLocationIndicator:true});
      if(!await Location.hasStartedLocationUpdatesAsync(name)||trial!==current)throw Error();
      current.running=true;
      notify();
    }catch{
      if(trial===current)trial=null;
      await halt();
      throw Error('Aggiornamento non confermato');
    }
  });
}
function usable(f:Fix,c:Trial,now:number) {
  const pos=f?.coords;
  return !!pos && Number.isFinite(f.timestamp) && f.timestamp>=c.start && f.timestamp>c.attempted &&
    f.timestamp<=now && now-f.timestamp<=120000 &&
    Number.isFinite(pos.latitude) && Math.abs(pos.latitude)<=90 &&
    Number.isFinite(pos.longitude) && Math.abs(pos.longitude)<=180 &&
    Number.isFinite(pos.accuracy) && pos.accuracy!==null && pos.accuracy>=0 && pos.accuracy<=100;
}
async function publish(c:Trial,fix:Fix){
  const controller=new AbortController();
  sending=controller;
  const timer=setTimeout(()=>controller.abort(),15000);
  try{
    // Limit rapid bursts without overriding a change in account or OS authorization.
    // Always check the server preference again before a new publication.
    if(c.last && fix.timestamp-c.last<15000){
      if(!always(await Location.getBackgroundPermissionsAsync()) ||
         (await getSOSSessionWithTimeout())?.user.id!==c.owner)
        return endIfCurrent(c,'Account o permesso cambiato. Prova GPS fermata.');
      return;
    }
    const session=await allowed(c);
    if(!session)return endIfCurrent(c,'Permesso, account o rete cambiati. Prova GPS fermata.');
    if(controller.signal.aborted || !active(c) || !usable(fix,c,Date.now()))return;
    const {latitude,longitude,accuracy}=fix.coords;
    if(accuracy===null)return;
    c.attempted=fix.timestamp;
    const reply=await requireSupabaseClient().rpc('update_my_sos_network_presence',{
      position_latitude:latitude,position_longitude:longitude,position_accuracy:accuracy,
      position_observed_at:new Date(fix.timestamp).toISOString(),update_source:'background',
    }).setHeader('Authorization','Bearer '+session.access_token).abortSignal(controller.signal);
    if(controller.signal.aborted || c!==trial)return;
    c.failed=!!reply.error || typeof reply.data!=='string' || !Number.isFinite(Date.parse(reply.data));
    if(!c.failed)c.last=fix.timestamp;
    if(reply.error?.code==='42501')return endIfCurrent(c,'Disponibilità non autorizzata. Prova GPS fermata.');
  }catch{
    if(c===trial)c.failed=true;
  }finally{
    if(controller.signal.aborted && c===trial)c.failed=true;
    if(sending===controller)sending=null;
    clearTimeout(timer);
    notify();
  }
}
if(Platform.OS==='ios')Tasks.defineTask<{locations?:Fix[]}>(name,async({data,error})=>{
  const c=trial;
  if(!c || error){await stop('Errore di posizione. Prova GPS fermata.').catch(()=>undefined);return;}
  if(expired(c)){await endIfCurrent(c,'Prova GPS scaduta.');return;}
  if(!active(c))return;
  const now=Date.now();
  // Retain at most one newer fix in memory while a request is in flight.
  // Never persist coordinates or replay them on the next launch.
  for(const f of data?.locations??[]){
    if(usable(f,c,now) && (!c.latest || f.timestamp>c.latest.timestamp))c.latest=f;
  }
  if(!c.latest || c.busy)return;
  c.busy=true;
  try{
    while(c.latest && active(c)){
      const fix=c.latest;
      c.latest=undefined;
      if(usable(fix,c,Date.now()))await publish(c,fix);
    }
  }finally{
    c.busy=false;
    c.latest=undefined;
    expireNearby();
  }
});
