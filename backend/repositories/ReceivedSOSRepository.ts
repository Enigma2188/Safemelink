import { BackendError } from '@/backend/errors/BackendError';
import { requireSupabaseClient } from '@/backend/supabaseClient';
import { SOSLifecycleRepository } from '@/backend/repositories/SOSLifecycleRepository';

const RECEIVED_SOS_REQUEST_TIMEOUT_MS = 12_000;

export class ReceivedSOSRequestTimeoutError extends Error {
  constructor() {
    super('Il dettaglio SOS non risponde. Controlla la rete e riprova.');
    this.name = 'ReceivedSOSRequestTimeoutError';
  }
}

export const ReceivedSOSRepository = {
  getStatus: SOSLifecycleRepository.getStatus,
  accept: SOSLifecycleRepository.accept,

  async listActive() {
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    try {
      const { data, error } = await Promise.race([
        requireSupabaseClient()
          .rpc('list_my_active_received_sos')
          .abortSignal(controller.signal),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => {
            reject(new ReceivedSOSRequestTimeoutError());
            controller.abort();
          }, RECEIVED_SOS_REQUEST_TIMEOUT_MS);
        }),
      ]);

      if (error) {
        throw new BackendError('Impossibile aggiornare gli SOS ricevuti.', error);
      }

      return data ?? [];
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        throw new ReceivedSOSRequestTimeoutError();
      }
      throw error;
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
  },

  async getById(sosId: string) {
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    try {
      // Some transports ignore abort. A late detail must never repopulate the
      // screen or hold all subsequent authorized reads indefinitely.
      const { data, error } = await Promise.race([
        requireSupabaseClient()
          .rpc('get_received_sos', { target_sos_id: sosId })
          .abortSignal(controller.signal)
          .single(),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => {
            reject(new ReceivedSOSRequestTimeoutError());
            controller.abort();
          }, RECEIVED_SOS_REQUEST_TIMEOUT_MS);
        }),
      ]);

      if (error) {
        throw new BackendError('Impossibile caricare il dettaglio SOS.', error);
      }

      return data;
    } catch (error: unknown) {
      if (controller.signal.aborted) {
        throw new ReceivedSOSRequestTimeoutError();
      }
      throw error;
    } finally {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
  },
};
