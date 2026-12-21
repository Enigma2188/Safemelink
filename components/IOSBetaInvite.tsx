import {useState} from 'react';
import {Pressable,Share,StyleSheet,Text,View} from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import {betaInvite,betaLink} from '@/services/IOSBetaInvite';

export function IOSBetaInvite(){
  const [visible,show]=useState(false);
  const [error,setError]=useState(false);
  async function send(){
    setError(false);
    try { await Share.share({message:betaInvite}); }
    catch { setError(true); }
  }
  return <View style={s.card}>
    <Text style={s.title}>Invita a provare SafeMeLink</Text>
    <Text style={s.copy}>Condividi l’invito pubblico alla beta per iPhone. Chi lo riceve dovrà installare TestFlight e riaprire l’invito sullo stesso telefono.</Text>
    <Pressable accessibilityRole="button" onPress={()=>void send()} style={s.button}>
      <Text style={s.text}>Condividi invito e istruzioni</Text>
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:visible}} onPress={()=>show(v=>!v)} style={s.secondary}>
      <Text style={s.link}>{visible?'Nascondi QR':'Mostra QR per un altro iPhone'}</Text>
    </Pressable>
    {visible&&<View style={s.code} accessible accessibilityLabel="Codice QR dell’invito pubblico SafeMeLink per TestFlight">
      <QRCode value={betaLink} size={186} quietZone={28} ecl="M" />
    </View>}
    {(error||visible)&&<>
      <Text selectable style={s.copy}>{betaLink}</Text>
      <Text style={s.copy}>Se compare “Riscatta codice”, riapri il link o inquadra di nuovo il QR dopo aver installato TestFlight. Se Apple segnala che la beta è piena o chiusa, contatta chi ti ha invitato.</Text>
    </>}
  </View>;
}
const s=StyleSheet.create({
  card:{padding:16,borderRadius:16,backgroundColor:'#FFF',gap:12},
  title:{fontSize:17,fontWeight:'700',color:'#18243D'},copy:{color:'#435672',fontSize:15,lineHeight:21},
  code:{alignItems:'center',paddingVertical:12,backgroundColor:'white'},
  button:{backgroundColor:'#3656A3',borderRadius:12,padding:14},
  text:{fontWeight:'700',color:'#FFF',textAlign:'center'},link:{fontWeight:'700',color:'#29468F',textAlign:'center'},
  secondary:{padding:12,borderRadius:12,borderWidth:1,borderColor:'#9CB1DE'},
});
