import { requireOptionalNativeModule } from 'expo-modules-core';

export interface VoiceNative {
  saveWord(owner:string, value:string): Promise<string>;
  loadWord(owner:string): Promise<string>;
  listen(id:string, phrase:string, filter:boolean, until:number, resume:boolean): Promise<string>;
  monitor(id:string): Promise<{state:string;seconds:number;lastAudio:number}>;
  claim(id:string): Promise<boolean>;
  disarm(id:string): Promise<void>;
  wakeCountdown(id:string): Promise<boolean>;
}
export function voiceNative() {
  const api = requireOptionalNativeModule<VoiceNative>('SMLVoiceLab');
  return typeof api?.listen==='function' && typeof api.claim==='function' && typeof api.monitor==='function' && typeof api.wakeCountdown==='function' && typeof api.disarm==='function' ? api : null;
}

export type VoicePhase = 'off'|'checking'|'listening'|'interrupted'|'paused';
export const voiceLabels:Record<VoicePhase,string>={
  off:'Protezione vocale disattivata', checking:'Verifica del microfono',
  listening:'Microfono in ascolto', interrupted:'Protezione vocale interrotta',
  paused:'Ascolto sospeso · verifica la ripresa dopo la chiamata'
};
let sequence = 0;
export function runLockedVoice(api:VoiceNative, phrase:string, until:number,
  display:(message:string,ended:boolean,phase:VoicePhase)=>void, deliver:(id:string, until:number)=>boolean, filter=false, resume=false, foreground=()=>true) {
  const id = 'sml-voice-'+Date.now()+'-'+(++sequence);
  let live = true;
  let heartbeat:ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    if (!live) return;
    live=false;
    clearInterval(heartbeat);
    void api.disarm(id).catch(()=>display('Arresto incerto. Controlla il microfono.',true,'interrupted'));
  };
  const failed = (reason?:string) => {
    if (!live) return;
    stop();
    const msg=reason==='expired'?'Tempo terminato. Riattiva per continuare.':
      reason==='interrupted'?'Chiamata o cambio audio. Riattiva in primo piano.':
      reason==='lost'?'Microfono interrotto. Verifica le cuffie.':
      'Ascolto terminato. Nessun avvio SOS confermato. Controlla la Home.';
    display(msg,true,'interrupted');
  };
  async function run() {
    try {
      if(!Number.isFinite(until)||until<=Date.now()||until>Date.now()+7200000)return failed('expired');
      const result = api.listen(id,phrase,filter,until,resume);
      let reading=false,matched=false;
      heartbeat=setInterval(()=>{
        if(!live||reading||!foreground())return;
        reading=true;
        void api.monitor(id).then(sample=>{
          if(!live||!foreground()||matched)return;
          if(sample.state==='paused')display('Riapri dopo la chiamata. Se la pausa continua, ferma e riattiva.',false,'paused');
          else if(sample.state==='running' && sample.seconds-sample.lastAudio<=2 && until>Date.now())
            display('SOS reale · restano fino a '+Math.ceil((until-Date.now())/60000)+' min',false,'listening');
          else display('Attendi la conferma prima di bloccare.',false,'checking');
        }).catch(()=>{if(!matched)failed();}).finally(()=>{reading=false;});
      },1500);
      const reason=await result;
      matched=true;
      clearInterval(heartbeat);
      if(!live)return;
      if(reason!=='match'||Date.now()>=until||!(await api.claim(id)))return failed(reason);
      if(!live)return;
      if(Date.now()>=until || !deliver(id,until))return failed();
      live=false; // Home owns the native task from this point.
    } catch {failed();}
  }
  void run();
  return stop;
}

// Register synchronously at recognition, even if React cannot commit another
// screen while locked. The native wake and the JS timer share a persisted claim.
export async function wakeLockedCountdown(
  api: Pick<VoiceNative,'wakeCountdown'>, ticket: string, deadline: number,
  armed: Promise<unknown>, current: () => boolean, due: () => Promise<unknown>,
) {
  if (!ticket || !Number.isFinite(deadline) || !current()) return;
  const [owns] = await Promise.all([api.wakeCountdown(ticket), armed]);
  if (!current()) return;
  if (!owns || Date.now() < deadline) throw Error('voice_wake_unavailable');
  await due();
}
