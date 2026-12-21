import { BackendError } from '@/backend/errors/BackendError';
import { requireSupabaseClient } from '@/backend/supabaseClient';
import { getSOSSessionWithTimeout } from '@/services/SOSSessionTimeout';
import { parseWatchdogSession, type IOSWatchdogConfig } from '@/services/IOSWatchdogContract';
import { isIOSWatchdogEnabled } from '@/services/IOSWatchdogGate';

async function tokenFor(userId: string) {
  if (!isIOSWatchdogEnabled()) throw new Error('Watchdog iOS disattivato.');
  const session = await getSOSSessionWithTimeout();
  if (session?.user.id !== userId) throw new Error('Sessione watchdog cambiata.');
  return session.access_token;
}
export const IOSWatchdogRepository = {
  async start(userId: string, requestId: string, config: IOSWatchdogConfig, signal: AbortSignal) {
    if(config.mode==='SOS_COUNTDOWN') throw new Error('Usa il conto alla rovescia dedicato.');
    const token = await tokenFor(userId);
    const { data, error } = await requireSupabaseClient().rpc('start_my_safety_watchdog_v2', {
      p_request_id: requestId, p_mode: config.mode, p_duration_minutes: config.durationMinutes,
      p_repeat_interval_minutes: config.repeatIntervalMinutes, p_repeat_total: config.repeatTotal,
    }).setHeader('Authorization', `Bearer ${token}`).abortSignal(signal);
    if (error) throw new BackendError('Avvio watchdog non confermato.', error);
    return parseWatchdogSession(data, userId);
  },
  async discover(userId: string, signal: AbortSignal) {
    const token = await tokenFor(userId);
    const { data, error } = await requireSupabaseClient().rpc('get_my_safety_watchdog_recovery_v2')
      .setHeader('Authorization', `Bearer ${token}`).abortSignal(signal);
    if (error) throw new BackendError('Recovery watchdog non confermato.', error);
    return data === null ? null : parseWatchdogSession(data, userId);
  },
  async get(userId: string, sessionId: string | null, signal: AbortSignal) {
    const token = await tokenFor(userId);
    const { data, error } = await requireSupabaseClient().rpc('get_my_safety_watchdog', { p_session_id: sessionId })
      .setHeader('Authorization', `Bearer ${token}`).abortSignal(signal);
    if (error?.code === '42501' && sessionId === null) return null;
    if (error) throw new BackendError('Stato watchdog non confermato.', error);
    return parseWatchdogSession(data, userId);
  },
  async transition(userId: string, sessionId: string, generation: number, action: 'confirm' | 'cancel', signal: AbortSignal) {
    const token = await tokenFor(userId);
    const { data, error } = await requireSupabaseClient().rpc(
      action === 'confirm' ? 'confirm_my_safety_watchdog' : 'cancel_my_safety_watchdog',
      { p_session_id: sessionId, p_generation: generation },
    ).setHeader('Authorization', `Bearer ${token}`).abortSignal(signal);
    if (error) throw new BackendError('Operazione watchdog non confermata.', error);
    return parseWatchdogSession(data, userId);
  },
};
