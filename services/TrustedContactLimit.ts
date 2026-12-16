export const MAX_TRUSTED_CONTACTS = 3;
export const TRUSTED_CONTACT_LIMIT_HELP =
  'Per aggiungere una persona, rimuovi prima uno dei contatti presenti.';
export const TRUSTED_CONTACT_LIMIT_MESSAGE =
  `Hai raggiunto il limite di ${MAX_TRUSTED_CONTACTS} contatti fidati. ${TRUSTED_CONTACT_LIMIT_HELP}`;

export class TrustedContactLimitError extends Error {
  constructor() {
    super(TRUSTED_CONTACT_LIMIT_MESSAGE);
    this.name = 'TrustedContactLimitError';
  }
}

export function assertTrustedContactCapacity(count: number) {
  if (count >= MAX_TRUSTED_CONTACTS) throw new TrustedContactLimitError();
}
