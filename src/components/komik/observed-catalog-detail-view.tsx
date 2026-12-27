"use client";

import { MangaSourceSelector } from "./manga-source-selector";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { apiClient } from "@/shared/api-client";
import { canonicalSourceKey, type CanonicalSourceIdentity } from "@/shared/lib/canonical-identity";
import { inspectObservedCatalog, type ObservedCatalogDetail } from "@/shared/lib/observed-catalog";
import { sourceReadScope } from "@/shared/sources/content-policy";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useDeviceOffline } from "@/shared/hooks/use-device-offline";
import { useDownloadStore } from "@/shared/store/download-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { isDiscoverySourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import { getMangaDetailHref, getReaderHref } from "@/shared/lib/routes";
import { resolveCanonicalResume } from "@/shared/lib/canonical-resume";
import { CatalogDetailSummary } from "./catalog-detail-summary";
import { CatalogBackButton } from "./catalog-back-button";
import { Button } from "@/components/ui/button";
import { BookmarkButton } from "./bookmark-button";

export function ObservedCatalogDetailView({refs,returnTo}:{refs:CanonicalSourceIdentity[];returnTo:string}) {
  const router=useRouter();
  const scope=useSettingsStore(sourceReadScope);
  const preferences=useSettingsStore(s=>s.perTitleSourcePreferences);
  const offline=useDeviceOffline();
  const downloads=useDownloadStore(s=>s.downloads);
  const history=useHistoryStore(s=>s.items);
  const disabled=useSourcePreferencesStore(s=>s.disabledSources);

  const available=refs.filter(ref=>{
    const meta=getSourceMetadata(ref.sourceId);
    return Boolean(meta && !meta.isDynamic && !meta.isNsfw &&
      isDiscoverySourceSystemEligible(meta) && meta.capabilities.detail && !disabled.includes(ref.sourceId));
  });
  const query=useQuery({
    queryKey:["catalog-observed-detail",available,scope],
    enabled:available.length>0,
    queryFn:async({signal})=>{
      // Only on explicit navigation, at most four public detail requests.
      // The source API remains the content/auth authority.
      const results=await Promise.allSettled(available.map(async ref=>({
        ...ref,detail:await apiClient.getDetail(ref.sourceId,ref.mangaId,{signal}),
      })));
      return results.flatMap(result=>result.status==="fulfilled"?[result.value]:[]);
    },
    retry:false,staleTime:5*60*1000,refetchOnWindowFocus:false,refetchOnReconnect:false,
  });
  const result=inspectObservedCatalog(refs,(query.data??[]) as ObservedCatalogDetail[]);
  const primary=result.visible[0];
  const refKeys=new Set(refs.map(ref=>canonicalSourceKey(ref.sourceId,ref.mangaId)));
  const lastRead=Object.values(history).filter(item=>refKeys.has(canonicalSourceKey(item.sourceId,item.mangaId)))
    .map(item=>({sourceId:item.sourceId,mangaId:item.mangaId,chapterId:item.chapterId,
      readAt:typeof item.readAt==="number"?item.readAt:Date.parse(String(item.readAt))||0}));
  const existingChoices=new Set(refs.map(ref=>preferences[ref.sourceId+"::"+ref.mangaId]).filter(Boolean));
  const preferred=existingChoices.size===1?[...existingChoices][0]:undefined;
  const decision=result.verified && (lastRead.length>0 || existingChoices.size<2) ? resolveCanonicalResume({
    bindings:refs,preferredSourceId:preferred,lastRead,
    disabledSourceIds:disabled,deviceOffline:offline,cachedSourceRefs:Object.values(downloads).filter(ref=>ref.status==="downloaded"),
    unavailableSourceIds:refs.filter(ref=>!result.visible.some(row=>row.sourceId===ref.sourceId && row.mangaId===ref.mangaId)).map(ref=>ref.sourceId),
  }):null;
  const resume=()=>{
    if(decision?.action==="resume"){
      const ref=decision.source;
      router.push(decision.chapterId?getReaderHref(ref.sourceId,ref.mangaId,decision.chapterId,returnTo):getMangaDetailHref(ref.sourceId,ref.mangaId,returnTo));
    } else router.push(getMangaDetailHref(primary.sourceId,primary.mangaId,returnTo));
  };
  return <main className="mx-auto w-full max-w-7xl space-y-6 px-4 py-6 pb-28 md:px-8">
    <CatalogBackButton fallback={returnTo} />
    {query.isFetching && !query.data ? <p role="status" className="text-sm text-text-secondary">Memeriksa detail sumber…</p> :
    !primary ? <section className="space-y-3 rounded-xl border border-border-subtle bg-surface-raised p-5">
      <h1 className="text-xl font-bold">Katalog belum tersedia</h1>
      <p className="text-sm text-text-secondary">Komik belum tersedia. Riwayatmu tetap tersimpan.</p>
      {available.length>0 && <Button variant="outline" onClick={()=>void query.refetch()}>Coba lagi</Button>}
    </section> :
    <>
      <CatalogDetailSummary
        title={primary.detail.title}
        author={primary.detail.author}
        coverUrl={primary.detail.coverUrl}
        sourceId={primary.sourceId}
        mangaId={primary.mangaId}
        actions={<>
          {(decision?.action === "unavailable" || decision?.action === "offline") ? <p role="status">Chapter terakhir belum tersedia. Riwayatmu tetap tersimpan.</p> :
            <Button variant="primary" onClick={resume}>{decision?.action === "resume" && decision.chapterId ? "Lanjut baca" : "Lihat chapter"}</Button>}
          <MangaSourceSelector sourceId={primary.sourceId} mangaId={primary.mangaId} title={primary.detail.title}
            verifiedSources={result.verified ? refs : undefined} alternatives={result.visible} returnTo={returnTo} />
          {result.workKey && <BookmarkButton sourceId={primary.sourceId} manga={{
            ...primary.detail,
            verifiedCatalogIdentity: { workId: result.workKey, refs },
          }} />}
        </>}
      >
        <div className="space-y-1 border-t border-border-default/70 pt-3">
          <h2 className="font-bold text-text-primary">Sinopsis</h2>
          <p>{primary.detail.description || "Sinopsis belum tersedia."}</p>
        </div>
        {result.visible.length < refs.length && <p role="status">Sebagian sumber belum tersedia.</p>}
      </CatalogDetailSummary>
    </>}
  </main>;
}
