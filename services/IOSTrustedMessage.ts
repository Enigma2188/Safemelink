import { requireOptionalNativeModule } from 'expo-modules-core';
import type { TrustedContact } from '@/services/ContactsService';
export function messageChoices(contacts:TrustedContact[]){
  const seen=new Set<string>();
  return [...contacts].sort((a,b)=>a.priority-b.priority).flatMap(c=>{
    const phone=(c.phoneE164||c.phone||'').replace(/[ ()-]/g,'');
    if(!/^\+?[0-9]{6,15}$/.test(phone)||seen.has(phone))return [];
    seen.add(phone);
    return [{phone,label:(c.name.trim()||'Contatto')+' · …'+phone.slice(-4)}];
  }).slice(0,3);
}
export async function openMessage(phone:string,body:string){
  const api=requireOptionalNativeModule<{trustedMessage:(phone:string,body:string)=>Promise<string>}>('SMLVoiceLab');
  if(!api?.trustedMessage||!body||!/^\+?[0-9]{6,15}$/.test(phone))return 'unavailable';
  return api.trustedMessage(phone,body);
}
