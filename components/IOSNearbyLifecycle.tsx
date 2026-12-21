import {useEffect,useLayoutEffect,useSyncExternalStore} from 'react';
import {AppState} from 'react-native';
import {useAuth} from '@/backend/auth/AuthProvider';
import {useSOSNetworkPresence} from './SOSNetworkPresenceProvider';
import {expireNearby,nearbyState,nearbyStore,resumeNearby,stopNearby} from '@/services/IOSNearby';

// The opt-in belongs to an authenticated session, never to a particular tab.
// No automatic activation, including after app termination or re-login.
export function IOSNearbyLifecycle(){
  const {session,isInitializing,isOffline}=useAuth();
  const {enabled,isSaving,isLoading}=useSOSNetworkPresence();
  const owner=enabled && !isSaving && !isLoading && !isInitializing && !isOffline ? session?.user.id : undefined;
  useSyncExternalStore(nearbyStore.subscribe,nearbyStore.get);
  const until=owner?nearbyState(owner)?.until:undefined;
  useLayoutEffect(()=>{
    const reset=()=>{void stopNearby().catch(()=>undefined);};
    if(!owner)reset();
    return reset;
  },[owner]);
  useEffect(()=>{
    if(!owner || !until)return;
    const timer=setTimeout(expireNearby,Math.max(0,until-Date.now()));
    const sub=AppState.addEventListener('change',s=>{if(s==='active')void resumeNearby();});
    return ()=>{clearTimeout(timer);sub.remove();};
  },[owner,until]);
  return null;
}
