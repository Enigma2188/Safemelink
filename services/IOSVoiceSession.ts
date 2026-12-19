import type { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';

type Speech = typeof ExpoSpeechRecognitionModule;
export type Mode = 'test' | 'sos';
export const normalize = (s: string) => s.normalize('NFC').toLowerCase()
  .replace(/[^a-zàèéìòù]+/gu, ' ').trim();
export const validPhrase = (s: string) => {
  const words = normalize(s).split(' ');
  return /^[a-zàèéìòù ]+$/iu.test(s) && words.length >= 2 && words.length <= 5 &&
    words.every(w => w.length >= 2) && normalize(s).length >= 8;
};

export function createSession(speech: Speech, eligible: () => boolean,
  report: (mode: Mode | null, text: string) => void, trigger: () => void, continuous: boolean) {
  let cancel: ((reason: string) => void) | undefined;
  async function begin(mode: Mode, phrase: string, until = Date.now()+55000) {
    if (cancel || !eligible() || !validPhrase(phrase)) return;
    let started = false, requested = false;
    const subs: {remove(): void}[] = [];
    let deadline = Date.now() + 30000;
    let timer: ReturnType<typeof setTimeout>;
    function finish(reason: string, abort = true) {
      if (cancel !== finish) return;
      cancel = undefined;
      clearTimeout(timer);
      subs.forEach(s => s.remove());
      if (requested && abort) {
        try { speech.abort(); } catch { reason = 'Errore microfono. Chiudi la schermata e controlla i permessi.'; }
      }
      report(null, reason);
    }
    cancel = finish;
    function current() {
      if (cancel !== finish) return false;
      if (eligible() && Date.now() < deadline) return true;
      finish('Ascolto interrotto.');
      return false;
    }
    report(mode, 'Preparazione…');
    timer = setTimeout(() => finish('Avvio scaduto. Riprova.'), 30000);
    try {
      const permission = await speech.requestPermissionsAsync();
      if (!current()) return;
      if (!permission.granted) return finish('Consenti microfono e riconoscimento vocale nelle Impostazioni di iPhone.');
      const state = await speech.getStateAsync();
      if (!current()) return;
      if (state !== 'inactive') return finish('Microfono occupato. Riprova tra poco.');
      subs.push(speech.addListener('start', () => {
        if (!current() || started) return;
        started = true;
        const remaining = until - Date.now();
        if (remaining <= 0) return finish('Sessione terminata.');
        deadline = Math.min(until, Date.now()+55000);
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (cancel !== finish) return;
          if (!eligible() || until-Date.now()<2000) return finish('Sessione terminata. Riattiva per continuare.');
          // Stop the old recognizer before binding new listeners. Never
          // resume after an interruption, permission error or manual stop.
          subs.splice(0).forEach(s=>s.remove());
          try { speech.abort(); } catch { return finish('Rinnovo interrotto.'); }
          requested = false;
          report(mode,'Pausa di rinnovo • microfono non attivo');
          timer=setTimeout(()=>{
            if(cancel!==finish)return;
            if(!eligible() || Date.now()>=until)return finish('Ascolto terminato.');
            cancel=undefined;
            void begin(mode,phrase,until);
          },1000);
        }, Math.min(55000,remaining));
        report(mode, mode === 'test' ? 'PROVA • Nessun invio' : 'IN ASCOLTO • SOS reale');
      }));
      subs.push(speech.addListener('result', event => {
        if (!current() || !started || !event.isFinal ||
            normalize(event.results[0]?.transcript ?? '') !== normalize(phrase)) return;
        if (mode === 'test') return finish('Frase riconosciuta. Nessun SOS inviato.');
        finish('Frase riconosciuta. Ascolto terminato.');
        if (eligible()) trigger();
      }));
      subs.push(speech.addListener('end', () => finish('Ascolto terminato. Puoi riattivarlo.', false)));
      subs.push(speech.addListener('error', () => finish('Ascolto interrotto o italiano locale non disponibile. Usa il tasto SOS.')));
      requested = true;
      speech.start({iosCategory:{category:'playAndRecord',categoryOptions:['mixWithOthers','defaultToSpeaker'],mode:'measurement'},lang: 'it-IT', continuous, interimResults: false,
        requiresOnDeviceRecognition: true, maxAlternatives: 1, recordingOptions: {persist: false}});
    } catch { finish('Avvio non riuscito. Usa il tasto SOS.'); }
  }
  return {begin, stop: () => cancel?.('Ascolto disattivato.')};
}
