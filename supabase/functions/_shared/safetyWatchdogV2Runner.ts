// Private Development pilot library. No endpoint, scheduler or automatic activation.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.109.0';
import { runSafetyWatchdogOutbox } from './safetyWatchdogWorker.ts';

const DEVELOPMENT_HOST = 'lwkxufnbjrpsehdkfmgy.supabase.co';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const scopedNames: Record<string, string> = {
  claim_safety_watchdog_outbox: 'claim_safety_watchdog_outbox_v2',
  finish_safety_watchdog_outbox: 'finish_safety_watchdog_outbox_v2',
  stage_safety_watchdog_deliveries: 'stage_safety_watchdog_deliveries_v2',
  claim_safety_watchdog_delivery: 'claim_safety_watchdog_delivery_v2',
  finish_safety_watchdog_delivery: 'finish_safety_watchdog_delivery_v2',
  reconcile_safety_watchdog_deliveries: 'reconcile_safety_watchdog_deliveries_v2',
};

export async function runIsolatedSafetyWatchdogV2(
  db: SupabaseClient,
  options: { enabled?: boolean; pilotUserId: string; expoAccessToken?: string },
  transport: typeof fetch = fetch,
): Promise<{ processed: number; accepted: number; uncertain: number; processorOutcome: string }> {
  if (options.enabled !== true) return { processed: 0, accepted: 0, uncertain: 0, processorOutcome: 'disabled' };
  const url = (db as unknown as { supabaseUrl: string }).supabaseUrl;
  const target = new URL(url);
  if (!UUID.test(options.pilotUserId) || target.protocol !== 'https:' || target.hostname !== DEVELOPMENT_HOST) {
    throw new Error('Isolated Development pilot configuration required.');
  }
  // Each RPC is a fresh transaction. Retry ONLY explicit rolled-back PG conflicts,
  // never HTTP uncertainty, provider sends or durable UNKNOWN attempts.
  const rpc = async (name: string, args: Record<string, unknown>) => {
    for (let attempt = 0; ; attempt += 1) {
      const result = await db.rpc(name, args);
      if (!result.error || !['40001', '40P01'].includes(result.error.code) || attempt === 2) return result;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  };
  const processor = await rpc('process_next_safety_watchdog_v2', { p_user_id: options.pilotUserId });
  if (processor.error) throw new Error('V2 processor failed.');
  const processorOutcome = String(processor.data?.outcome ?? 'unknown');
  const scoped = {
    from: db.from.bind(db),
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      if (scopedNames[name]) {
        const result = await rpc(scopedNames[name], { ...args, p_user_id: options.pilotUserId });
        if (name.startsWith('claim_') && result.data && result.data.ownerId !== options.pilotUserId) {
          throw new Error('V2 claim owner mismatch.');
        }
        return result;
      }
      const action = name === 'claim_sos_push_dispatch' ? 'claim'
        : name === 'release_sos_push_dispatch' ? 'release'
        : name === 'prepare_sos_delivery' ? 'prepare' : null;
      if (!action) throw new Error('Unscoped worker RPC forbidden.');
      return rpc('safety_watchdog_v2_dispatch_action', {
        p_user_id: options.pilotUserId, p_sos_id: args.target_sos_id,
        p_action: action, p_claim_id: args.requested_claim_id ?? args.expected_claim_id ?? null,
      });
    },
  } as unknown as SupabaseClient;
  const totals = await runSafetyWatchdogOutbox(scoped, options.expoAccessToken, transport);
  return { ...totals, processorOutcome };
}
