import { NeighborhoodNetworkRepository } from '@/backend/repositories/NeighborhoodNetworkRepository';
import { AuthService } from '@/backend/auth/AuthService';
import { LocationService } from '@/services/LocationService';

const preferenceRevisions = new Map<string, number>();
const preferenceQueues = new Map<string, Promise<unknown>>();
const revision = (userId: string) => preferenceRevisions.get(userId) ?? 0;
const orderedPreference = (userId: string, operation: () => Promise<void>) => {
  const result = (preferenceQueues.get(userId) ?? Promise.resolve()).catch(() => undefined).then(operation);
  preferenceQueues.set(userId, result);
  const release = () => { if (preferenceQueues.get(userId) === result) preferenceQueues.delete(userId); };
  void result.then(release, release);
  return result;
};
const INVITE_TOKEN_PATTERN = /^NQ-[0-9A-F]{32}$/;

const freshLocationFor = async (userId: string) => {
  const location = await LocationService.getCurrentLocation({ timeoutMs: 15_000, accuracy: 'high' });
  const session = await AuthService.getSession();
  if (!session || session.user.id !== userId) throw new Error('Sessione cambiata. Riprova.');
  const age = Date.now() - Date.parse(location.observedAt ?? '');
  if (!Number.isFinite(location.latitude) || Math.abs(location.latitude) > 90 ||
    !Number.isFinite(location.longitude) || Math.abs(location.longitude) > 180 ||
    !Number.isFinite(age) || age < -30_000 || age > 120_000 ||
    location.source !== 'fresh' || location.accuracy === null || !Number.isFinite(location.accuracy) || location.accuracy < 0 || location.accuracy > 100 || !location.observedAt) {
    throw new Error('Posizione troppo imprecisa. Attiva il GPS e riprova.');
  }
  return { latitude: location.latitude, longitude: location.longitude, accuracy: location.accuracy, observedAt: location.observedAt };
};

export const NeighborhoodNetworkService = {
  listInvitations: NeighborhoodNetworkRepository.listInvitations,

  load: async () => {
    const [networks, invitations, discoveryOptIn] = await Promise.all([
      NeighborhoodNetworkRepository.getOverview(),
      NeighborhoodNetworkRepository.listInvitations(),
      NeighborhoodNetworkRepository.getDiscoveryPreference(),
    ]);
    const network = networks[0] ?? null;
    const members = network
      ? await NeighborhoodNetworkRepository.listMembers(network.network_id)
      : [];
    const discussions = network ? await NeighborhoodNetworkRepository.listDiscussions() : [];
    return { network, members, invitations, discoveryOptIn, discussions };
  },

  async setDiscoveryPreference(userId: string, enabled: boolean) {
    const expected = revision(userId) + 1;
    preferenceRevisions.set(userId, expected);
    if (!enabled) return orderedPreference(userId, async () => {
      await NeighborhoodNetworkRepository.setDiscoveryPreference(userId, false);
    });
    const location = await freshLocationFor(userId);
    if (revision(userId) !== expected) return;
    return orderedPreference(userId, async () => {
      if (revision(userId) !== expected) return;
      await NeighborhoodNetworkRepository.setDiscoveryPreference(userId, true);
      if (revision(userId) !== expected) return;
      await NeighborhoodNetworkRepository.publishDiscoveryPresence(userId, location);
    });
  },

  async refreshDiscoveryPresence(userId: string) {
    const expected = revision(userId);
    const location = await freshLocationFor(userId);
    if (revision(userId) !== expected) return;
    await NeighborhoodNetworkRepository.publishDiscoveryPresence(userId, location);
  },

  async inviteNearby(userId: string, networkId: string) {
    const location = await freshLocationFor(userId);
    await NeighborhoodNetworkRepository.publishDiscoveryPresence(userId, location, true);
    return NeighborhoodNetworkRepository.inviteNearby(userId, networkId);
  },

  create(name: string) {
    const normalized = name.trim().replace(/\s+/g, ' ');
    if (normalized.length < 3 || normalized.length > 60) {
      throw new Error('Il nome deve contenere da 3 a 60 caratteri.');
    }
    return NeighborhoodNetworkRepository.createNetwork(normalized);
  },

  generateInviteToken: NeighborhoodNetworkRepository.generateInviteToken,

  invite(networkId: string, inviteToken: string) {
    const normalized = inviteToken.trim().toUpperCase();
    if (!INVITE_TOKEN_PATTERN.test(normalized)) {
      throw new Error('Inserisci il codice temporaneo NQ-… generato dall’altra persona.');
    }
    return NeighborhoodNetworkRepository.invite(networkId, normalized);
  },

  respond: NeighborhoodNetworkRepository.respond,
  cancelInvitation: NeighborhoodNetworkRepository.cancelInvitation,
  removeMember: NeighborhoodNetworkRepository.removeMember,
  leave: NeighborhoodNetworkRepository.leave,
  listDiscussions: NeighborhoodNetworkRepository.listDiscussions,
  createDiscussion(networkId: string, title: string, category: string) {
    const normalizedTitle = title.trim().replace(/\s+/g, ' ');
    if (normalizedTitle.length < 3 || normalizedTitle.length > 100) {
      throw new Error('Il titolo deve contenere da 3 a 100 caratteri.');
    }
    if (!['Sicurezza', 'Aiuto', 'Informazioni', 'Altro'].includes(category)) {
      throw new Error('Scegli una categoria.');
    }
    return NeighborhoodNetworkRepository.createDiscussion(networkId, normalizedTitle, category);
  },
  listMessages: NeighborhoodNetworkRepository.listMessages,
  createMessage(discussionId: string, body: string) {
    const normalizedBody = body.trim();
    if (normalizedBody.length < 1 || normalizedBody.length > 2000) {
      throw new Error('Il messaggio deve contenere da 1 a 2000 caratteri.');
    }
    return NeighborhoodNetworkRepository.createMessage(discussionId, normalizedBody);
  },
  closeDiscussion: NeighborhoodNetworkRepository.closeDiscussion,
};
