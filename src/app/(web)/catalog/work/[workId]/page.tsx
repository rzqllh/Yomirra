import { MangaSourceSelector } from "@/components/komik/manga-source-selector";
import { CatalogDetailSummary } from "@/components/komik/catalog-detail-summary";
import { socialPreview } from "@/shared/lib/social-preview";
import {cache, Suspense} from "react";
import type {Metadata} from "next";
import Link from "next/link";
import {notFound} from "next/navigation";
import {getReviewedCatalogWork} from "@/shared/lib/reviewed-catalog";
import { loadReviewedChapterGroups } from "@/server/lib/catalog/reviewed-chapter-evidence";
import { isUnifiedCatalogActive } from "@/server/lib/catalog/shadow-comparator";
import {queryCatalogIndex} from "@/server/lib/catalog/catalog-index";
import {getRuntimeSources} from "@/server/lib/sources/runtime-sources";
import {sourceManager} from "@/server/lib/sources/source-manager";
import {getServerReadOptions, loadSourceDetail} from "@/server/lib/sources/content-access";
import {isDiscoverySourceSystemEligible} from "@/shared/sources/discovery-source-policy";
import {classifyContent, isSourceContentVisible} from "@/shared/sources/content-policy";
import {getCatalogWorkHref, getMangaDetailHref} from "@/shared/lib/routes";
import {ReviewedWorkBookmark} from "@/components/komik/reviewed-work-bookmark";
import { CanonicalChapterList } from "@/components/komik/canonical-chapter-list";
import { BookmarkButton } from "@/components/komik/bookmark-button";
import { CatalogBackButton } from "@/components/komik/catalog-back-button";
import { formatDisplayFormat, formatDisplayStatus } from "@/shared/lib/comic-display-labels";
import type {MangaDetail} from "@/shared/sources/source-types";

export const dynamic="force-dynamic";

const FAIL_CLOSED_METADATA: Metadata={
  title:"Katalog karya - Yomirra",
  robots:{index:false,follow:false},
};

const SAFE_DYNAMIC_WORK_ID_RE = /^[a-z0-9][a-z0-9._:-]{1,239}$/i;

function decodeWorkIdSegment(raw: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw).trim();
  } catch {
    return null;
  }
  if (!decoded || decoded.includes("..") || !SAFE_DYNAMIC_WORK_ID_RE.test(decoded)) {
    return null;
  }
  return decoded;
}

const loadDynamicCatalogWork=cache(async (workId: string)=>{
  if (!isUnifiedCatalogActive()) return null;
  const readOptions=await getServerReadOptions();
  const hideNsfw=readOptions.hideNsfw!==false;
  const catalogRes=await queryCatalogIndex({workIds:[workId],hideNsfw,page:1,pageSize:1});
  if(!catalogRes.available||catalogRes.result.items.length===0)return null;

  const item=catalogRes.result.items[0];
  if(hideNsfw&&(item.isNsfw||item.contentRating!=="safe"))return null;

  const sources=await getRuntimeSources();
  const sourceById=new Map(sources.map(source=>[source.id.toLowerCase(),source]));
  const verifiedBindings=item.bindings.filter(binding=>{
    if(!binding.isAvailable)return false;
    if(binding.confidence!=="CONFIRMED"&&binding.confidence!=="HIGH_CONFIDENCE")return false;
    const source=sourceById.get(binding.sourceId.toLowerCase());
    return Boolean(source&&!source.isDynamic&&isDiscoverySourceSystemEligible(source)&&isSourceContentVisible(source,hideNsfw));
  }).slice(0,8);

  return {item,sourceById,verifiedBindings,snapshotId:catalogRes.snapshotId};
});

function buildCatalogWorkDescription(item:{
  title:string;
  synopsisVerified?:string;
  format?:string;
  status?:string;
  authors:string[];
}):string{
  const rawSynopsis=typeof item.synopsisVerified==="string"
    ? item.synopsisVerified.replace(/\s+/g," ").trim()
    : "";
  if(rawSynopsis){
    if(rawSynopsis.length<=160)return rawSynopsis;
    const cut=rawSynopsis.slice(0,157);
    const lastSpace=cut.lastIndexOf(" ");
    return `${(lastSpace>100?cut.slice(0,lastSpace):cut).trimEnd()}...`;
  }
  const metaParts=[
    formatDisplayFormat(item.format),
    formatDisplayStatus(item.status),
    item.authors.slice(0,3).join(", "),
  ].filter(Boolean);
  return metaParts.length>0
    ? `${item.title} (${metaParts.join(" · ")}) di katalog Yomirra.`
    : `${item.title} di katalog komik Yomirra.`;
}

export async function generateMetadata({params}:{params:Promise<{workId:string}>}):Promise<Metadata>{
  const {workId: rawWorkId}=await params;
  if(getReviewedCatalogWork(rawWorkId))return FAIL_CLOSED_METADATA;

  const workId=decodeWorkIdSegment(rawWorkId);
  if(!workId)return FAIL_CLOSED_METADATA;

  try{
    const loaded=await loadDynamicCatalogWork(workId);
    if(!loaded)return FAIL_CLOSED_METADATA;

    const {item,verifiedBindings}=loaded;
    if(item.isNsfw||item.contentRating!=="safe")return FAIL_CLOSED_METADATA;

    return {
      title:`${item.title} - Yomirra`,
      description:buildCatalogWorkDescription(item),
      ...(verifiedBindings.length ? socialPreview({
        title: item.title + " — Yomirra", description: buildCatalogWorkDescription(item),
        path: "/catalog/work/" + encodeURIComponent(workId), coverUrl: verifiedBindings.find(binding => binding.coverUrl)?.coverUrl,
      }) : {}),
      alternates:{canonical:"/catalog/work/"+encodeURIComponent(workId)},
      robots:verifiedBindings.length>0
        ? {index:true,follow:true}
        : {index:false,follow:true},
    };
  }catch{
    return FAIL_CLOSED_METADATA;
  }
}

export default async function ReviewedWorkPage({params}:{params:Promise<{workId:string}>}){
  const {workId: rawWorkId}=await params;
  const work=getReviewedCatalogWork(rawWorkId);
  if(work){
    const sources=await getRuntimeSources();
    const candidates=work.bindings.filter(binding=>sources.some(source=>
      source.id===binding.sourceId && !source.isDynamic && !source.isNsfw && isDiscoverySourceSystemEligible(source)
    )).slice(0,4);
    // No fanout for a nonexistent work. Only reviewed exact references and
    // independently safe detail records may be shown. Never import chapter IDs.
    const available=(await Promise.all(candidates.map(async binding=>{
      try{
        const source=await sourceManager.getSource(binding.sourceId);
        const detail=await loadSourceDetail(source,binding.mangaId,{hideNsfw:true});
        if(detail.id!==binding.mangaId || classifyContent(detail)!=="SAFE")return null;
        return {sourceId:binding.sourceId,mangaId:binding.mangaId,sourceName:source.name,detail};
      }catch{return null;}
    }))).filter((row):row is {sourceId:string;mangaId:string;sourceName:string;detail:MangaDetail}=>row!==null);
    const primary=available[0];
    return <main className="mx-auto max-w-4xl space-y-6 px-4 py-6 pb-24">
      <CatalogBackButton fallback="/library" />
      <CatalogDetailSummary title={primary?.detail.title ?? "Komik belum tersedia"}
        author={primary?.detail.author} coverUrl={primary?.detail.coverUrl}
        sourceId={primary?.sourceId} mangaId={primary?.mangaId}
        actions={primary && <>
          <ReviewedWorkBookmark workId={rawWorkId} primary={primary} bindings={available.map(({sourceId,mangaId})=>({sourceId,mangaId}))}/>
          <MangaSourceSelector sourceId={primary.sourceId} mangaId={primary.mangaId}
            title={primary.detail.title} verifiedSources={available.map(({sourceId,mangaId})=>({sourceId,mangaId}))}
            returnTo={"/catalog/work/"+encodeURIComponent(rawWorkId)} />
          <Link href={getMangaDetailHref(primary.sourceId, primary.mangaId, "/catalog/work/"+encodeURIComponent(rawWorkId))}>Lihat chapter</Link>
        </>}>
        <p>{primary ? primary.detail.description || "Sinopsis belum tersedia." : "Sumber belum tersedia. Riwayatmu tetap tersimpan."}</p>
      </CatalogDetailSummary>
    </main>;
  }

  const workId=decodeWorkIdSegment(rawWorkId);
  if(!workId)notFound();

  const loaded=await loadDynamicCatalogWork(workId);
  if(!loaded)notFound();

  const {item,sourceById,verifiedBindings,snapshotId}=loaded;

  const metaParts=[
    formatDisplayFormat(item.format),
    formatDisplayStatus(item.status),
    item.authors.slice(0,3).join(", "),
  ].filter(Boolean);
  const returnTo="/catalog/work/"+encodeURIComponent(workId);
  const confirmed = verifiedBindings.filter(binding => binding.confidence === "CONFIRMED");
  const chapterSources = confirmed.map(binding => ({
    sourceId: binding.sourceId,
    mangaId: binding.sourceMangaId,
    name: sourceById.get(binding.sourceId.toLowerCase())?.name ?? binding.sourceId,
    language: binding.language,
  }));
  const primary = confirmed[0];

  return <main className="mx-auto max-w-4xl space-y-6 px-4 py-6 pb-24">
    <CatalogBackButton fallback="/search" />
    <CatalogDetailSummary title={item.title} sourceId={primary?.sourceId} mangaId={primary?.sourceMangaId}
      coverUrl={primary?.coverUrl} actions={<>
        {primary && <MangaSourceSelector sourceId={primary.sourceId} mangaId={primary.sourceMangaId}
          title={item.title} verifiedSources={chapterSources} returnTo={returnTo} />}
        {primary && <BookmarkButton sourceId={primary.sourceId} manga={{
          id: primary.sourceMangaId,
          title: item.title,
          coverUrl: primary.coverUrl ?? "",
          contentRating: item.contentRating,
          isNsfw: item.isNsfw,
          verifiedCatalogIdentity: { workId, refs: chapterSources },
        }} />}
      </>}>
      {metaParts.length>0&&<p className="text-sm text-text-secondary">{metaParts.join(" · ")}</p>}
      {item.synopsisVerified
        ?<p className="whitespace-pre-wrap text-sm text-text-secondary">{item.synopsisVerified}</p>
        :<p className="text-sm text-text-secondary">Sinopsis belum tersedia.</p>}
      {Array.isArray(item.genres)&&item.genres.length>0&&(
        <p className="text-xs text-text-secondary">Genre: {item.genres.slice(0,12).join(" · ")}</p>
      )}
      {workId.startsWith("mangabaka:")&&(
        <p className="text-xs text-text-secondary">Data diadaptasi dari <a className="underline" href="https://mangabaka.org/">MangaBaka</a> · <a className="underline" href="https://mangabaka.org/about/data-license">Lisensi</a>.</p>
      )}
    </CatalogDetailSummary>
    <CanonicalChapterList workId={workId} sources={chapterSources} returnTo={returnTo}
      reviewed={loadReviewedChapterGroups().filter(group => group.workId === workId)} />
    {!primary && <section className="space-y-2">
      <p>Belum ada sumber bacaan untuk judul ini.</p>
      <Link className="text-sm text-accent underline" href={`/search?q=${encodeURIComponent(item.title)}`}>Cari sumber bacaan</Link>
    </section>}
    <Suspense fallback={null}>
      <CatalogRelatedWorks workId={workId} genres={item.genres} snapshotId={snapshotId} />
    </Suspense>
  </main>;
}

async function CatalogRelatedWorks({ workId, genres, snapshotId }: {
  workId: string;
  genres?: string[];
  snapshotId: string;
}) {
  if (!genres?.length) return null;
  const query = await queryCatalogIndex({
    genres: genres.slice(0, 12),
    genreMode: "or",
    hideNsfw: true,
    onlyAvailable: true,
    page: 1,
    pageSize: 7,
    surface: "jelajah",
    sort: "popular",
  }).catch(() => null);
  if (!query?.available || query.snapshotId !== snapshotId) return null;
  const related = query.result.items.filter(item => item.workId !== workId).slice(0, 6);
  if (!related.length) return null;
  return (
    <section aria-label="Komik dengan genre serupa" className="space-y-2">
      <h2 className="text-lg font-semibold">Komik dengan genre serupa</h2>
      <ul className="space-y-1">
        {related.map(item => (
          <li key={item.workId}>
            <Link className="block min-h-11 rounded-lg px-3 py-2 text-text-primary hover:bg-surface-hover"
              prefetch={false} href={getCatalogWorkHref(item.workId)!}>
              {item.title}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
