// Every removed form links an anchor in the v5 migration guide.
export const MIGRATION_GUIDE = 'https://native-federation.com/docs/v5/migration';

export function removedInV5(removed: string, replacement: string, anchor: string): Error {
  return new Error(
    `${removed} was removed in v5. Use ${replacement}. See ${MIGRATION_GUIDE}#${anchor}.`
  );
}
