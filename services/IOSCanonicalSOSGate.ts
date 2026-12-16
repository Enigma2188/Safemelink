import { Platform } from 'react-native';

// Deliberately not controlled by storage, environment, UI or backend allowlist.
// A future reviewed rollout must explicitly change this gate.
const IOS_CANONICAL_SOS_V2_ENABLED = false;
export const isIOSCanonicalSOSEnabled = () =>
  Platform.OS === 'ios' && IOS_CANONICAL_SOS_V2_ENABLED;
