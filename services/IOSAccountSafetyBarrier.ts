// In-memory intent barrier, iOS callers only. Not an Android/backend guard.
const leaving = new Set<string>();
export const IOSAccountSafetyBarrier = {
  begin(userId: string) {
    if (leaving.has(userId)) throw new Error('Disconnessione già in corso.');
    leaving.add(userId);
  },
  end(userId: string) { leaving.delete(userId); },
  assertLaunchAllowed(userId: string) {
    if (leaving.has(userId)) throw new Error('Disconnessione in corso: nessuna nuova protezione avviata.');
  },
};
