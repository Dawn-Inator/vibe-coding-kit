// Supply authenticated clients yourself. Never log request bodies or secret values.
// These callbacks illustrate the integration contract; client methods must enforce ACLs
// and provide authoritative metadata. No network or resource mutation occurs on import.
export function vaultSyncAdapter(sourceClient, destinationClient) {
  if (!sourceClient || !destinationClient) throw new Error('authenticated clients required');
  return {
    async readSource(request) {
      return sourceClient.readVersion(request); // {value, version, expiresAt}
    },
    async writeDestination(request) {
      await destinationClient.writeVersion(request);
    },
    async readDestinationMetadata(request) {
      return destinationClient.readVersionMetadata(request); // {sourceVersion, expiresAt}
    },
  };
}
