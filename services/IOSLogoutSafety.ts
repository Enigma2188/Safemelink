import { isIOSCanonicalSOSEnabled } from '@/services/IOSCanonicalSOSGate';
import { isIOSWatchdogEnabled } from '@/services/IOSWatchdogGate';
import { IOSWatchdogRuntime } from '@/services/IOSWatchdogRuntime';
import { IOSCanonicalSOSService } from '@/services/IOSCanonicalSOSService';
import { IOSCanonicalSOSRepository } from '@/backend/repositories/IOSCanonicalSOSRepository';
import { IOSAccountSafetyBarrier } from '@/services/IOSAccountSafetyBarrier';

export const IOSLogoutSafety = {
  async prepare(userId: string) {
    if (!isIOSCanonicalSOSEnabled()) return;
    IOSAccountSafetyBarrier.begin(userId);
    try {
      // Queue behind any submitted manual launch, without executing an unsent countdown.
      await IOSCanonicalSOSService.recover(userId);
      if (isIOSWatchdogEnabled()) {
        let state = await IOSWatchdogRuntime.recover(userId);
        if (state && ['ACTIVE', 'AWAITING_CONFIRMATION'].includes(state.session.state)) {
          state = await IOSWatchdogRuntime.cancel(userId, state.session.id, state.session.generation);
        }
        if (state?.actionUnconfirmed || (state && ['ACTIVE', 'AWAITING_CONFIRMATION'].includes(state.session.state))) {
          throw new Error('STOP server non confermato. Rimani connesso e riprova con una rete disponibile.');
        }
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        if (await IOSCanonicalSOSRepository.hasActive(userId, controller.signal)) {
          throw new Error('SOS ancora attivo. Chiudilo dalla Home prima di disconnetterti.');
        }
      } finally { clearTimeout(timer); }
      // Keep barrier until signOut succeeds/fails; AuthProvider releases it in finally.
    } catch (error) {
      IOSAccountSafetyBarrier.end(userId);
      throw error;
    }
  },
  release(userId: string) { IOSAccountSafetyBarrier.end(userId); },
};
