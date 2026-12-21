import type { SOSLocation } from '@/services/LocationService';
import type { HomeLocation } from '@/storage/GoHomeStorage';

function valid(point: Pick<HomeLocation,'latitude'|'longitude'>) {
  return Number.isFinite(point.latitude) && Math.abs(point.latitude)<=90 &&
    Number.isFinite(point.longitude) && Math.abs(point.longitude)<=180;
}

// A fresh user-requested estimate is never proof of arrival.
export function usableCurrentFix(fix:SOSLocation,now:number) {
  const age=now-Date.parse(fix.observedAt??'');
  return fix.source==='fresh' && age>=0 && age<=120000 && valid(fix) &&
    fix.accuracy!==null && Number.isFinite(fix.accuracy) && fix.accuracy>=0 && fix.accuracy<=100;
}

export function usableHomeFix(fix:SOSLocation,home:HomeLocation,now:number) {
  return valid(home) && usableCurrentFix(fix,now);
}
