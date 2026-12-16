import type { Database, SosStatus } from '@/backend/database.types';

export type CanonicalSOSState = {
  sos_id: string;
  status: SosStatus | null;
  lifecycle: 'active' | 'terminal' | 'missing';
  sos: Database['public']['Tables']['sos']['Row'] | null;
};
export type CanonicalSOS = CanonicalSOSState & {
  outcome: 'created' | 'reused_active' | 'replayed';
  operation_result: 'created' | 'reused_active';
};
export const isSOSOperationUUID = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export function parseCanonicalSOS(value: unknown, userId: string): CanonicalSOS;
export function parseCanonicalSOS(value: unknown, userId: string, finishing: true): CanonicalSOSState;
export function parseCanonicalSOS(value: unknown, userId: string, finishing = false): CanonicalSOSState {
  if (!value || typeof value !== 'object') throw new Error('Risposta SOS V2 non valida.');
  const v = value as CanonicalSOS;
  if (!isSOSOperationUUID(v.sos_id ?? '') ||
    (!finishing && (!['created', 'reused_active', 'replayed'].includes(v.outcome) ||
      !['created', 'reused_active'].includes(v.operation_result))) ||
    !['active', 'terminal', 'missing'].includes(v.lifecycle)) throw new Error('Contratto SOS V2 non valido.');
  if (v.lifecycle === 'missing') {
    if (v.status !== null || v.sos !== null || v.outcome !== 'replayed' || finishing) throw new Error('SOS V2 mancante incoerente.');
  } else {
    const statuses = v.lifecycle === 'active' ? ['open', 'accepted'] : ['closed', 'cancelled'];
    if (!statuses.includes(v.status ?? '') || v.sos?.id !== v.sos_id ||
      v.sos?.user_id !== userId || v.sos?.status !== v.status ||
      !Number.isFinite(Date.parse(v.sos?.created_at ?? ''))) throw new Error('Stato SOS V2 incoerente.');
    const row = v.sos;
    if (!row || (row.latitude === null) !== (row.longitude === null) ||
      (row.latitude !== null && (typeof row.latitude !== 'number' || !Number.isFinite(row.latitude) || Math.abs(row.latitude) > 90)) ||
      (row.longitude !== null && (typeof row.longitude !== 'number' || !Number.isFinite(row.longitude) || Math.abs(row.longitude) > 180)) ||
      (row.accuracy !== null && (typeof row.accuracy !== 'number' || !Number.isFinite(row.accuracy) || row.accuracy < 0))) {
      throw new Error('Posizione SOS V2 incoerente.');
    }
  }
  if (finishing && v.lifecycle !== 'terminal') throw new Error('Chiusura SOS V2 non confermata.');
  if (!finishing && v.outcome !== 'replayed' &&
    (v.lifecycle !== 'active' || v.operation_result !== v.outcome)) throw new Error('Esito SOS V2 incoerente.');
  return v;
}
