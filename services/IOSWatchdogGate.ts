import { Platform } from 'react-native';
import { isIOSCanonicalSOSEnabled } from '@/services/IOSCanonicalSOSGate';

// No environment/UI preference can enable preventive protection without review.
const IOS_WATCHDOG_CLIENT_ENABLED = false;
export const isIOSWatchdogEnabled = () =>
  Platform.OS === 'ios' && IOS_WATCHDOG_CLIENT_ENABLED && isIOSCanonicalSOSEnabled();
