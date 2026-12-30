import type { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';

type Speech = typeof ExpoSpeechRecognitionModule;
export type Mode = 'test' | 'sos';
export const normalize = (s: string) => s.normalize('NFC').toLowerCase()
  // Only ignore pauses and punctuation. Dropping digits or unknown words
  // would turn a longer utterance into a false match.
  .replace(/[\s.,!?;:…’'«»“”"–—-]+/gu, ' ').trim();
export const validPhrase = (s: string) => {
  const words = normalize(s).split(' ');
  return s.length <= 54 && /^[a-zàèéìòù ]+$/iu.test(s) && words.length >= 1 && words.length <= 5 &&
    words.every(w => w.length >= 2) && normalize(s).length >= 2;
};

function failure(code?: string) {
  switch (code) {
    case 'not-allowed': return 'Controlla Microfono e Riconoscimento vocale nelle Impostazioni di iPhone.';
    case 'interrupted': return 'Chiamata o audio interrotto. Riattiva quando sei pronto.';
    case 'audio-capture':
    case 'busy': return 'Microfono occupato o non disponibile. Controlla cuffie e altre app.';
    case 'language-not-supported':
    case 'service-not-allowed': return 'Riconoscimento locale italiano non disponibile. Usa il tasto SOS.';
    case 'no-speech': return 'Nessuna voce rilevata. Riduci il volume e riprova.';
    default: return 'Ascolto interrotto. Usa il tasto SOS.';
  }
}

export function createSession(speech: Speech, eligible: () => boolean,
  report: (mode: Mode | null, text: string) => void, trigger: () => void, continuous: boolean) {
  let cancel: ((reason: string) => void) | undefined;
  let asking = false;
  let awake: (() => void) | undefined;

  async function begin(mode: Mode, phrase: string, until = Date.now()+55000, filter = false, retries = 0) {
    if (cancel || !eligible() || !validPhrase(phrase) || !Number.isFinite(until) || until <= Date.now()) return;
    let started = false, requested = false, different = false, partial = false;
    const subs: {remove(): void}[] = [];
    let deadline = Math.min(until, Date.now()+30000);
    let timer: ReturnType<typeof setTimeout>;
    function detach() {
      clearTimeout(timer);
      subs.splice(0).forEach(s => s.remove());
    }
    function finish(reason: string, abort = true) {
      if (cancel !== finish) return;
      cancel = undefined;
      asking = false;
      awake?.();
      awake = undefined;
      detach();
      if (requested && abort) {
        try { speech.abort(); } catch { reason = 'Errore microfono. Chiudi la schermata e controlla i permessi.'; }
      }
      report(null, reason);
    }
    cancel = finish;
    function current() {
      if (cancel !== finish) return false;
      if (eligible() && Date.now() < deadline && Date.now() < until) return true;
      finish('Ascolto interrotto.');
      return false;
    }
    // A restart is a new listener set with the original absolute end time.
    // Only the timer or a routine recognition ending can request one.
    function renew(early: boolean) {
      if (cancel !== finish) return;
      if (!eligible() || until-Date.now()<2000) return finish('Sessione terminata. Riattiva per continuare.');
      detach();
      cancel = pause;
      function pause(reason: string) {
        if (cancel !== pause) return;
        cancel = finish;
        finish(reason);
      }
      if (!early) {
        try { speech.abort(); } catch { return pause('Rinnovo interrotto.'); }
      }
      requested = false;
      report(mode,'Pausa di rinnovo • microfono non attivo');
      timer=setTimeout(()=>{
        if(cancel!==pause)return;
        if(!eligible() || Date.now()>=until)return pause('Ascolto terminato.');
        cancel=undefined;
        void begin(mode,phrase,until,filter,early ? retries+1 : 0);
      },1000);
    }
    report(mode, 'Preparazione…');
    timer = setTimeout(() => finish('Avvio scaduto. Riprova.'), Math.max(0,deadline-Date.now()));
    try {
      asking = true;
      const permission = await speech.requestPermissionsAsync();
      if (cancel !== finish) return;
      if (!permission.granted) return finish(failure('not-allowed'));
      // The iOS permission sheet can resolve before the app becomes active.
      // Moving to background, closing, or timing out invalidates this attempt.
      if (!eligible()) await new Promise<void>(resolve => { awake = resolve; });
      if (!current()) return;
      asking = false;
      const state = await speech.getStateAsync();
      if (!current()) return;
      if (state !== 'inactive') return finish(failure('busy'));
      subs.push(speech.addListener('start', () => {
        if (!current() || started) return;
        started = true;
        const remaining = until - Date.now();
        deadline = Math.min(until, Date.now()+55000);
        clearTimeout(timer);
        timer = setTimeout(() => renew(false), Math.min(55000,remaining));
        report(mode, mode === 'test' ? 'PROVA • Nessun invio' : 'IN ASCOLTO • SOS reale');
      }));
      subs.push(speech.addListener('result', event => {
        if (!current() || !started) return;
        const text = event.results[0]?.transcript;
        if (!text?.trim()) return;
        if (!event.isFinal) {
          if (!partial && mode==='test') report(mode,'Voce rilevata. Attendo la frase completa…');
          partial = true;
          return;
        }
        if (normalize(text) !== normalize(phrase)) {
          different = true;
          if (mode==='test') report(mode,'Frase diversa. Pronuncia solo le parole scelte e fai una pausa.');
          return;
        }
        if (mode === 'test') return finish('Frase riconosciuta. Nessun SOS inviato.');
        finish('Frase riconosciuta. Ascolto terminato.');
        if (eligible()) trigger();
      }));
      subs.push(speech.addListener('end', () => {
        if (cancel !== finish) return;
        if (!continuous && started && different && retries<3 && until-Date.now()>55000) return renew(true);
        finish(different ? 'Frase diversa. Riprova in un luogo più silenzioso.' :
          partial ? 'Voce rilevata senza conferma della frase. Riprova.' : 'Ascolto terminato. Puoi riattivarlo.', false);
      }));
      subs.push(speech.addListener('error', e => finish(failure(e?.error))));
      requested = true;
      speech.start({iosCategory:{category:'playAndRecord',categoryOptions:['mixWithOthers','defaultToSpeaker'],mode:'measurement'},
        iosVoiceProcessingEnabled: filter, lang:'it-IT', continuous, interimResults:true,
        requiresOnDeviceRecognition:true, maxAlternatives:1, recordingOptions:{persist:false}});
    } catch { finish('Avvio non riuscito. Usa il tasto SOS.'); }
  }
  return {
    begin,
    stop: () => cancel?.('Ascolto disattivato.'),
    appState(state: string) {
      if (state==='active') { awake?.(); awake=undefined; return; }
      if (state==='inactive' && asking) return;
      cancel?.('Ascolto fermato da iOS o dal cambio app. Riattiva per continuare.');
    },
  };
}
