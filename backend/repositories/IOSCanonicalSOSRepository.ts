import { requireSupabaseClient } from '@/backend/supabaseClient';
import { BackendError } from '@/backend/errors/BackendError';
import type { SOSLocation } from '@/services/LocationService';
import { parseCanonicalSOS } from '@/services/IOSCanonicalSOSContract';
import { getSOSSessionWithTimeout } from '@/services/SOSSessionTimeout';

async function ownerToken(userId: string) {
  const session = await getSOSSessionWithTimeout();
  if (session?.user.id !== userId) throw new Error('Sessione SOS V2 cambiata.');
  return session.access_token;
}

export const IOSCanonicalSOSRepository = {
  async hasActive(userId: string, signal: AbortSignal) {
    const token = await ownerToken(userId);
    const { data, error } = await requireSupabaseClient().from('sos').select('id')
      .eq('user_id', userId).in('status', ['open', 'accepted']).limit(1)
      .setHeader('Authorization', `Bearer ${token}`).abortSignal(signal);
    if (error) throw new BackendError('Stato SOS non confermato: disconnessione sospesa.', error);
    return Boolean(data?.length);
  },
  async create(userId: string, operationId: string, location: SOSLocation | null, signal: AbortSignal) {
    const token = await ownerToken(userId);
    const { data, error } = await requireSupabaseClient().rpc('create_or_reuse_my_sos_v2', {
      p_operation_id: operationId,
      p_latitude: location?.latitude ?? null,
      p_longitude: location?.longitude ?? null,
      p_accuracy: location?.accuracy ?? null,
      p_observed_at: location?.observedAt ?? null,
    }).setHeader('Authorization', `Bearer ${token}`).abortSignal(signal);
    if (error) throw new BackendError('Operazione SOS V2 non confermata; recuperare la stessa operazione.', error);
    return parseCanonicalSOS(data, userId);
  },
  async finish(userId: string, sosId: string, status: 'closed' | 'cancelled', signal: AbortSignal) {
    const token = await ownerToken(userId);
    const { data, error } = await requireSupabaseClient().rpc('finish_my_sos_v2', {
      p_sos_id: sosId, p_status: status,
    }).setHeader('Authorization', `Bearer ${token}`).abortSignal(signal);
    if (error) throw new BackendError('Chiusura SOS V2 non confermata.', error);
    return parseCanonicalSOS(data, userId, true);
  },
};
