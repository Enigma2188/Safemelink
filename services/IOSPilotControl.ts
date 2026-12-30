import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import {AppState,Platform} from 'react-native';
import {supabaseConfig} from '@/backend/config';
import {requireSupabaseClient} from '@/backend/supabaseClient';
import type {Database} from '@/backend/database.types';
import {getSOSSessionWithTimeout} from '@/services/SOSSessionTimeout';
import {IOSLocalCheck} from '@/services/IOSLocalCheck';
import {SafetyNotificationPreferenceStorage} from '@/storage/SafetyNotificationPreferenceStorage';
import {isSOSOperationUUID} from '@/services/IOSCanonicalSOSContract';
import {parseWatchdogSession,isWatchdogActive,validateWatchdogConfig,type IOSWatchdogConfig,type IOSWatchdogSession} from '@/services/IOSWatchdogContract';

type Args=Database['public']['Functions']['sml_r21_control']['Args'];
export type PilotState={ready:boolean;session:IOSWatchdogSession|null;serverAt:number;received:number;ticket:string|null};
export const pilotEnvironment=()=>Platform.OS==='ios'&&supabaseConfig.url.replace(/\/$/,'')==='https://lwkxufnbjrpsehdkfmgy.supabase.co';
// Match the restricted R21 RPC, not the wider general watchdog contract.
export function validatePilotConfig(config:IOSWatchdogConfig){
  if(config.mode==='SOS_COUNTDOWN')throw Error('mode');
  validateWatchdogConfig(config);
  if(config.durationMinutes>720||config.repeatIntervalMinutes>720)throw Error('limit');
}
const marker=(id:string)=>'sml:ios:pilot21:'+id;
const jobs=new Set<string>();
const leaving=new Set<string>();
async function auth(owner:string){
  const session=await getSOSSessionWithTimeout();
  if(!owner||session?.user.id!==owner||!pilotEnvironment())throw Error('account');
  return session.access_token;
}
async function rpc(owner:string,args:Args,valid?:()=>boolean):Promise<PilotState>{
  const token=await auth(owner);
  if(args.p_action==='start'&&(!valid?.()||AppState.currentState!=='active'))throw Error('stale');
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),8000);
  try{
    const {data,error}=await requireSupabaseClient().rpc('sml_r21_control',args)
      .setHeader('Authorization','Bearer '+token).abortSignal(controller.signal);
    const received=Date.now();
    if(error?.code==='PGRST202'||error?.code==='42883')throw Error('missing_control');
    if(error||!data||typeof data!=='object'||Array.isArray(data)||data.eligible!==true||
       typeof data.ready!=='boolean'||typeof data.serverTime!=='string'||!Number.isFinite(Date.parse(data.serverTime)))throw Error('unavailable');
    const session=data.session===null?null:parseWatchdogSession(data.session,owner);
    if(session?.mode==='SOS_COUNTDOWN')throw Error('mode');
    const ticket=typeof data.ticket==='string'&&isSOSOperationUUID(data.ticket)?data.ticket:null;
    await auth(owner);
    return {ready:data.ready,serverAt:Date.parse(data.serverTime),received,session,ticket};
  }finally{clearTimeout(timer);}
}
export const IOSPilotControl={
  pending:(id:string)=>AsyncStorage.getItem(marker(id)),
  async beforeLogout(id:string){
    if(jobs.has(id)||leaving.has(id))throw Error('Verifica la prova prima di uscire.');
    leaving.add(id);
    if(await AsyncStorage.getItem(marker(id)))throw Error('Apri Checkpoint, verifica lo stato e termina la prova server prima di uscire.');
  },
  release(id:string){leaving.delete(id);},
  async run(id:string,op:'status'|'start'|'confirm'|'cancel',valid:()=>boolean,config?:IOSWatchdogConfig,current?:IOSWatchdogSession){
    if(!pilotEnvironment()||!valid()||jobs.has(id)||leaving.has(id))throw Error('busy');
    jobs.add(id);
    try{
      let state:PilotState;
      if(op==='start'){
        if(!config||config.mode==='SOS_COUNTDOWN')throw Error('mode');
        validatePilotConfig(config);
        if(await this.pending(id)||await IOSLocalCheck.inspect(id))throw Error('pending');
        const p=await Notifications.getPermissionsAsync();
        if(!p.granted||p.ios?.allowsAlert===false||p.ios?.allowsDisplayOnLockScreen===false||
          p.ios?.status===Notifications.IosAuthorizationStatus.PROVISIONAL||!await SafetyNotificationPreferenceStorage.get(id))throw Error('permission');
        const intent=await rpc(id,{p_action:'prepare'});
        if(!intent.ready||!intent.ticket||intent.session&&isWatchdogActive(intent.session)||!valid()||AppState.currentState!=='active')throw Error('unavailable');
        await AsyncStorage.setItem(marker(id),'pending');
        if(!valid()||AppState.currentState!=='active'||Date.now()<intent.received||
            Date.now()-intent.received>=12000)throw Error('inactive');
        state=await rpc(id,{p_action:'start',p_ticket:intent.ticket,p_mode:config.mode,p_minutes:config.durationMinutes,
          p_total:config.repeatTotal,p_interval:config.repeatIntervalMinutes},valid);
        const s=state.session;
        if(!s||s.request_id!==intent.ticket||s.mode!==config.mode||s.duration_minutes!==config.durationMinutes||
          s.repeat_total!==config.repeatTotal||s.repeat_interval_minutes!==config.repeatIntervalMinutes)throw Error('mismatch');
      }else if(op==='status'){
        state=await rpc(id,{p_action:'status'});
      }else{
        if(!current||current.user_id!==id||!isWatchdogActive(current))throw Error('stale');
        state=await rpc(id,{p_action:op,p_session:current.id,p_generation:current.generation});
        if(state.session?.id!==current.id||(op==='cancel'?state.session.state!=='CANCELLED':
          !(state.session.state==='COMPLETE'||state.session.generation===current.generation+1)))throw Error('uncertain');
      }
      if(state.session&&isWatchdogActive(state.session))await AsyncStorage.setItem(marker(id),'active');
      else await AsyncStorage.removeItem(marker(id));
      return state;
    }finally{jobs.delete(id);}
  },
};
