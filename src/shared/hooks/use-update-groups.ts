import { useMemo } from "react";
import { canonicalSourceKey, type CanonicalSourceIdentity } from "@/shared/lib/canonical-identity";
import { useLibraryIdentityStore } from "@/shared/store/library-identity-store";

export function useUpdateGroups() {
  const clusters = useLibraryIdentityStore(state => state.overlay.clusters);
  return useMemo(() => {
    const keys = new Map<string, string>();
    const primary = new Set<string>();
    const id = (ref: CanonicalSourceIdentity) => canonicalSourceKey(ref.sourceId, ref.mangaId);
    for (const cluster of Object.values(clusters)) {
      for (const member of cluster.members) keys.set(id(member), "cluster:" + cluster.clusterId);
      if (cluster.primary) primary.add(id(cluster.primary));
    }
    return {
      key: (ref: CanonicalSourceIdentity) => keys.get(id(ref)) ?? id(ref),
      isPrimary: (ref: CanonicalSourceIdentity) => primary.has(id(ref)),
    };
  }, [clusters]);
}
