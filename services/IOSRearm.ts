export type Consent = {owner:string; until:number; locked?:boolean; local?:string; remote?:string};
type EventKey = {id:string; remoteSosId?:string|null};
export function renewal(consent:Consent|null, owner:string, event:EventKey|null,
  confirmed:string|null, now:number) {
  if (!consent || !owner || !event?.id || !confirmed || consent.owner!==owner ||
      consent.local!==event.id || consent.remote!==confirmed || event.remoteSosId!==confirmed ||
      !Number.isFinite(consent.until) || consent.until<=now+2000 || consent.until>now+(consent.locked?7200000:600000)) return 0;
  return consent.until;
}
