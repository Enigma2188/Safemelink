import { isSOSOperationUUID } from '@/services/IOSCanonicalSOSContract';

export type IOSWatchdogMode = 'CHECKPOINT' | 'HOME_RETURN';
export type IOSWatchdogSession = {
  id: string; user_id: string; request_id: string; mode: IOSWatchdogMode | 'SOS_COUNTDOWN';
  state: 'ACTIVE' | 'AWAITING_CONFIRMATION' | 'COMPLETE' | 'CANCELLED' | 'ESCALATED' | 'ABSORBED';
  generation: number; duration_minutes: number; repeat_interval_minutes: number; repeat_total: number; repeat_completed: number;
  operation_id: string; sos_id: string | null; created_at: string; updated_at: string;
  next_check_at: string; confirmation_deadline_at: string;
};
export type IOSWatchdogConfig = { mode: IOSWatchdogSession['mode']; durationMinutes: number; repeatIntervalMinutes: number; repeatTotal: number };

export function validateWatchdogConfig(config: IOSWatchdogConfig) {
  if (config.mode==='SOS_COUNTDOWN' && config.durationMinutes===1 && config.repeatIntervalMinutes===1 && config.repeatTotal===1) return;
  if (!['CHECKPOINT', 'HOME_RETURN'].includes(config.mode) ||
    !Number.isInteger(config.durationMinutes) || config.durationMinutes < 1 ||
    config.durationMinutes > (config.mode === 'CHECKPOINT' ? 779 : 10080) ||
    !Number.isInteger(config.repeatIntervalMinutes) || config.repeatIntervalMinutes < 1 ||
    config.repeatIntervalMinutes > (config.mode === 'CHECKPOINT' ? 779 : 10080) ||
    (config.mode === 'HOME_RETURN' && config.repeatIntervalMinutes !== config.durationMinutes) ||
    !Number.isInteger(config.repeatTotal) || config.repeatTotal < 1 || config.repeatTotal > 10 ||
    (config.mode === 'HOME_RETURN' && config.repeatTotal !== 1)) throw new Error('Configurazione watchdog iOS non valida.');
}
export function parseWatchdogSession(value: unknown, userId: string): IOSWatchdogSession {
  // Composite RPCs may be represented as a single row or a one-row collection.
  if (Array.isArray(value)) {
    if (value.length !== 1) throw new Error('Risposta watchdog non univoca.');
    value = value[0];
  }
  if (!value || typeof value !== 'object') throw new Error('Risposta watchdog non valida.');
  const s = value as IOSWatchdogSession;
  validateWatchdogConfig({ mode: s.mode, durationMinutes: s.duration_minutes, repeatIntervalMinutes: s.repeat_interval_minutes, repeatTotal: s.repeat_total });
  if (s.user_id !== userId || ![s.id, s.request_id, s.operation_id].every(isSOSOperationUUID) ||
    !['ACTIVE', 'AWAITING_CONFIRMATION', 'COMPLETE', 'CANCELLED', 'ESCALATED', 'ABSORBED'].includes(s.state) ||
    !Number.isInteger(s.generation) || s.generation < 1 || s.generation > s.repeat_total ||
    !Number.isInteger(s.repeat_completed) || s.repeat_completed < 0 || s.repeat_completed > s.repeat_total ||
    ![s.created_at, s.updated_at, s.next_check_at, s.confirmation_deadline_at].every((v) => Number.isFinite(Date.parse(v))) ||
    Date.parse(s.confirmation_deadline_at) - Date.parse(s.next_check_at) !== (s.mode==='SOS_COUNTDOWN'?10_000:30_000) ||
    (s.mode==='SOS_COUNTDOWN' && !['AWAITING_CONFIRMATION','CANCELLED','ABSORBED','ESCALATED'].includes(s.state)) ||
    (s.state === 'ESCALATED' ? !isSOSOperationUUID(s.sos_id ?? '') : s.sos_id !== null) ||
    (s.state === 'COMPLETE' && s.repeat_completed !== s.repeat_total)) throw new Error('Contratto watchdog iOS incoerente.');
  return s;
}
export const isWatchdogActive = (s: IOSWatchdogSession) => s.state === 'ACTIVE' || s.state === 'AWAITING_CONFIRMATION';
// Presentation only: local time NEVER changes server state or launches an SOS.
export function watchdogPresentation(s: IOSWatchdogSession, now = Date.now()) {
  if (!isWatchdogActive(s)) return 'terminal' as const;
  if (now >= Date.parse(s.confirmation_deadline_at)) return 'awaiting_server' as const;
  if (s.state === 'AWAITING_CONFIRMATION' || now >= Date.parse(s.next_check_at)) return 'confirmation' as const;
  return 'waiting' as const;
}
export function parseWatchdogNotification(data: unknown) {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const sessionId = d.type === 'safety_check' ? d.watchdogSessionId
    : d.type === 'safety_check_due' ? d.sessionId : null;
  return typeof sessionId === 'string' && isSOSOperationUUID(sessionId) &&
    Number.isInteger(d.generation) && Number(d.generation) >= 1 && Number(d.generation) <= 10
    ? { sessionId, generation: Number(d.generation) } : null;
}
