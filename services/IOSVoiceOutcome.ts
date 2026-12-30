import { SOSLifecycleService } from '@/services/SOSLifecycleService';
import { getSOSSessionWithTimeout } from '@/services/SOSSessionTimeout';
import type { SafetyExpirationSchedule } from '@/storage/SafetyExpirationStorage';

export const unknownVoiceOutcome = 'Esito SOS vocale incerto. La consegna ai contatti non è confermata.';
export const missedVoiceOutcome = 'Tempo scaduto. L’invio vocale non è partito. Se serve, usa SOS manuale.';

export async function inspectVoiceOutcome(owner: string, schedule: SafetyExpirationSchedule) {
  if (!owner || schedule.phase !== 'failed' || schedule.kind !== 'manual_sos' ||
      !schedule.sessionId.startsWith('ios-voice/')) return unknownVoiceOutcome;
  if (schedule.iosVoiceMissed) return missedVoiceOutcome;
  const id = schedule.iosVoiceId;
  if (!id || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) return unknownVoiceOutcome;
  try {
    if ((await getSOSSessionWithTimeout())?.user.id !== owner) return unknownVoiceOutcome;
    const state = await SOSLifecycleService.getStatus(id);
    if ((await getSOSSessionWithTimeout())?.user.id !== owner ||
        state.is_owner !== true || state.sos_id !== id) return unknownVoiceOutcome;
    switch (state.sos_status) {
      case 'open':
      case 'accepted': return 'SOS vocale attivo sul server al controllo. Consegna a tutti i contatti non verificata.';
      case 'closed': return 'Al controllo il server indica che questo SOS vocale è chiuso.';
      case 'cancelled': return 'Al controllo il server indica che questo SOS vocale è annullato.';
    }
  } catch { /* Missing, inaccessible and timed-out records are inconclusive. */ }
  return unknownVoiceOutcome;
}
