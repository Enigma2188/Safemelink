import {useCallback,useEffect,useRef,useState} from 'react';
import {AppState,Linking,Pressable,StyleSheet,Text,View} from 'react-native';
import {inspectIOS} from '@/services/IOSDiagnostics';
import {iosPushStatus,retryIOSPush} from './PushTokenRegistrar';
import {nearbyStopUnconfirmed,stopNearby} from '@/services/IOSNearby';

export function IOSDiagnostics({owner}:{owner:string}){
  const [lines,setLines]=useState<string[]>([]);
  const [busy,setBusy]=useState(false);
  const epoch=useRef(0);
  const refresh=useCallback(async(retry=false)=>{
    const n=++epoch.current;
    setBusy(true);
    try{
      const status=retry?await retryIOSPush(owner):undefined;
      if(n!==epoch.current)return;
      const data=await inspectIOS(owner);
      if(n===epoch.current)setLines([...data,'Registrazione push · '+(status??iosPushStatus(owner))]);
    }catch{if(n===epoch.current)setLines(['Diagnosi non disponibile. Riprova.']);}
    finally{if(n===epoch.current)setBusy(false);}
  },[owner]);
  useEffect(()=>{
    const generation=epoch;
    setLines([]);
    setBusy(false);
    const sub=AppState.addEventListener('change',s=>{if(s==='active' && generation.current>0)void refresh();});
    return ()=>{++generation.current;sub.remove();};
  },[refresh]);
  return <View style={s.box}>
    <Text style={s.head}>Diagnostica iPhone</Text>
    <Text style={s.copy}>Controlla versione, permessi e registrazione per gli avvisi. La verifica non accende microfono e GPS e non invia SOS.</Text>
    {!!lines.length && <>
      <Text style={s.list} selectable>{lines.join('\n')}</Text>
      <Text style={s.copy}>Una registrazione confermata non garantisce la consegna. Per gli avvisi verifica anche Full immersion. Per la voce usa la prova senza invio.</Text>
      <Pressable style={s.button} accessibilityRole="button" disabled={busy} onPress={()=>void refresh(true)}>
        <Text style={s.link}>Riprova registrazione avvisi</Text>
      </Pressable>
      <Text style={s.copy}>Può chiedere il permesso per le notifiche. Non invia un avviso di prova. Checkpoint e Torno a casa restano promemoria locali.</Text>
      {nearbyStopUnconfirmed() && <Pressable style={s.button} accessibilityRole="button" onPress={()=>void stopNearby().catch(()=>undefined).then(()=>refresh())}>
        <Text style={s.link}>Riprova a fermare il GPS dei vicini</Text>
      </Pressable>}
      <Pressable style={s.button} accessibilityRole="button" onPress={()=>void Linking.openSettings().catch(()=>setLines(['Apri Impostazioni → SafeMeLink.']))}>
        <Text style={s.link}>Apri impostazioni iPhone</Text>
      </Pressable>
    </>}
    <Pressable style={s.button} disabled={busy} accessibilityRole="button" onPress={()=>void refresh()}>
      <Text style={s.link}>{busy?'Verifica in corso…':lines.length?'Aggiorna diagnosi':'Controlla iPhone'}</Text>
    </Pressable>
  </View>;
}
const s=StyleSheet.create({
  box:{backgroundColor:'#10243C',padding:16,gap:12,borderRadius:16},head:{color:'white',fontSize:17,fontWeight:'700'},
  copy:{color:'#D2E7FF',fontSize:15,lineHeight:21},list:{color:'white',fontSize:15,lineHeight:24},
  button:{padding:13,backgroundColor:'#20405F',borderRadius:12},link:{color:'#99F1E1',fontWeight:'700',textAlign:'center'},
});
