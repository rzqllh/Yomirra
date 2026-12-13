// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { initializeApp, deleteApp, type FirebaseApp } from "firebase/app";
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword, type Auth } from "firebase/auth";
import { getFirestore, connectFirestoreEmulator, doc, getDocFromServer, setDoc, terminate, type Firestore } from "firebase/firestore";
import Redis from "ioredis";
import { writeReadableSnapshot } from "../../../../scripts/readable-catalog-v3.mjs";
import { executeIndexedCatalogQuery } from "@/server/lib/catalog/indexed-query";
import { applyIncrementalSyncBatch, getBuiltinSqlite, planIncrementalSync, type SqliteDatabaseLike } from "@/server/lib/catalog/incremental-sync";
import { CATALOG_STAGING_POINTER_KEY, selectCatalogSlot, SWITCH_CATALOG_LUA } from "@/server/lib/metadata/catalog-slots.mjs";

const session=vi.hoisted(()=>({current:null as {auth:Auth;db:Firestore}|null}));
vi.mock("@/shared/lib/firebase",()=>({initFirebase:async()=>session.current}));
import { readCanonicalPreferredSources, writeCanonicalPreferredSource, commitCanonicalPreferredSources } from "../canonical-preference-cloud";

const enabled=process.env.YOMIRRA_FIREBASE_EMULATOR_TEST==="1";
const clients:{app:FirebaseApp;auth:Auth;db:Firestore}[]=[];
const projectId="demo-yomirra-release";
function device(name:string){
  const app=initializeApp({projectId,apiKey:"emulator-only-key",authDomain:"localhost"},name);
  const auth=getAuth(app);
  connectAuthEmulator(auth,"http://127.0.0.1:9099",{disableWarnings:true});
  const db=getFirestore(app);
  connectFirestoreEmulator(db,"127.0.0.1",8080);
  const client={app,auth,db};
  clients.push(client);
  return client;
}
describe.skipIf(!enabled)("canonical preferences against isolated Firebase Auth + Firestore emulators",()=>{
  let a:ReturnType<typeof device>,b:ReturnType<typeof device>,other:ReturnType<typeof device>,guest:ReturnType<typeof device>,uid:string;
  beforeAll(async()=>{
    if(process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:8080" || process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9099"){
      throw new Error("Refusing to run without explicit loopback emulators");
    }
    a=device("device-a");b=device("device-b");other=device("other-account");guest=device("guest");
    const ownerEmail=`owner-${randomUUID()}@example.test`;
    const owner=await createUserWithEmailAndPassword(a.auth,ownerEmail,"emulator-password-a");
    uid=owner.user.uid;
    await signInWithEmailAndPassword(b.auth,ownerEmail,"emulator-password-a");
    await createUserWithEmailAndPassword(other.auth,`other-${randomUUID()}@example.test`,"emulator-password-b");
    expect(b.auth.currentUser?.uid).toBe(uid);
  },30000);
  afterAll(async()=>{
    for(const client of clients) {
      await terminate(client.db);
      await deleteApp(client.app);
    }
    session.current=null;
  },15000);
  it("syncs separate preferences across two authenticated clients without overwriting other titles",async()=>{
    session.current=a;
    await writeCanonicalPreferredSource(uid,"work.a","mangadex");
    session.current=b;
    expect({...await readCanonicalPreferredSources(uid)}).toEqual({"work.a":"mangadex"});
    await writeCanonicalPreferredSource(uid,"work.b","shinigami");
    session.current=a;
    expect({...await readCanonicalPreferredSources(uid)}).toEqual({"work.a":"mangadex","work.b":"shinigami"});
    await writeCanonicalPreferredSource(uid,"work.a",null);
    session.current=b;
    expect({...await readCanonicalPreferredSources(uid)}).toEqual({"work.b":"shinigami"});
  },30000);
  it("rejects a stale guest merge snapshot after the second client updates cloud data",async()=>{
    session.current=a;
    const expected=await readCanonicalPreferredSources(uid);
    session.current=b;
    await writeCanonicalPreferredSource(uid,"merge-fixture","mangadex");
    session.current=a;
    await expect(commitCanonicalPreferredSources(uid,{"guest-choice":"shinigami"},expected)).rejects.toThrow("CANONICAL_PREFERENCE_STALE_SNAPSHOT");
    const current=await readCanonicalPreferredSources(uid);
    expect(current["merge-fixture"]).toBe("mangadex");
    await commitCanonicalPreferredSources(uid,{...current,"guest-choice":"shinigami"},current);
    session.current=b;
    expect((await readCanonicalPreferredSources(uid))["guest-choice"]).toBe("shinigami");
  },30000);
  it("enforces actual Firestore rules for unrelated authenticated accounts and unauthenticated guests",async()=>{
    for(const client of [other,guest]){
      const ref=doc(client.db,"users",uid,"preferences","canonicalSources");
      await expect(getDocFromServer(ref)).rejects.toMatchObject({code:"permission-denied"});
      await expect(setDoc(ref,{values:{"foreign":"shinigami"}},{merge:true})).rejects.toMatchObject({code:"permission-denied"});
      session.current=client;
      await expect(writeCanonicalPreferredSource(uid,"foreign","shinigami")).rejects.toThrow("Authenticated account changed");
    }
    session.current=a;
    expect((await readCanonicalPreferredSources(uid)).foreign).toBeUndefined();
  },30000);

  it("keeps an authenticated preference through a wrong-CAS and readable catalog A → B → A", async () => {
    const sqlite = getBuiltinSqlite();
    if (!sqlite) throw new Error("Built-in SQLite is required by the isolated catalog drill");
    const { DatabaseSync } = sqlite;
    const dbA = new DatabaseSync(":memory:");
    const dbB = new DatabaseSync(":memory:");
    // The Redis service is runner-local and dedicated to this evidence job.
    // Use a different loopback port when a local instance already owns 6379.
    const redis = process.env.YOMIRRA_DRILL_LOOPBACK_REDIS === "1"
      ? new Redis({ host: "127.0.0.1", port: Number(process.env.YOMIRRA_DRILL_LOOPBACK_REDIS_PORT ?? 6379), lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 0 })
      : null;
    let fixturePointer: string | null = null;
    const key = `${CATALOG_STAGING_POINTER_KEY}:fixture:${randomUUID()}`;
    const readPointer = () => redis ? redis.get(key) : Promise.resolve(fixturePointer);
    try {
      await redis?.connect();
      expect(await readPointer()).toBeNull();
      const workId = "source:fixture-work";
      const now = new Date().toISOString();
      const build = async (db: SqliteDatabaseLike, sourceId: "shinigami" | "mangadex") => {
        const { snapshot } = await writeReadableSnapshot(db, [{
          work: { workId, provider: "shinigami", title: "Fixture comic", format: "unknown", contentRating: "safe", updatedAt: now },
          bindings: [{ sourceId, sourceMangaId: `fixture-${sourceId}`, confidence: "CONFIRMED", lastSyncedAt: null, isAvailable: true }],
          chapters: [{ sourceId, sourceChapterId: `chapter-${sourceId}`, language: "id", chapterNumber: 1, chapterLabel: "Chapter 1", publishedAt: now, updatedAt: now }],
        }], { apply: applyIncrementalSyncBatch, plan: planIncrementalSync });
        return { origin: "http://127.0.0.1", token: "fixture-only", namespace: "", snapshot };
      };
      const slotA = await build(dbA, "shinigami");
      const slotB = await build(dbB, "mangadex");
      expect(slotA.snapshot).not.toBe(slotB.snapshot);
      const slots = { primary: slotA, standby: slotB, pointer: true };
      const switchPointer = async (expected: string, target: string) => {
        if (redis) return Number(await redis.eval(SWITCH_CATALOG_LUA, 1, key, expected, target, slotA.snapshot));
        if ((fixturePointer ?? slotA.snapshot) !== expected) return 0;
        fixturePointer = target;
        return 1;
      };
      const readActive = async () => {
        const active = selectCatalogSlot(slots, await readPointer());
        if (!active) throw new Error("Unrecognized fixture pointer");
        const db = active.snapshot === slotA.snapshot ? dbA : dbB;
        const data = await executeIndexedCatalogQuery({
          source: "sqlite-v3",
          expectedSnapshotId: active.snapshot,
          fallbackSnapshotId: active.snapshot,
          requireReadableManifest: true,
          executor: { async executeBatch(queries) {
            return queries.map(({ sql, args = [] }) => {
              if (!/^\s*(?:WITH\b|SELECT\b|PRAGMA\b)/i.test(sql)) throw new Error("Fixture catalog query must be read-only");
              return db.prepare(sql).all(...args);
            });
          } },
        }, { q: "Fixture comic", onlyAvailable: true });
        if (!data.available) throw new Error(`Fixture catalog unavailable: ${data.reason}`);
        const chapters = db.prepare("SELECT source_id, source_chapter_id, language FROM chapters WHERE work_id = ?").all(workId);
        return { snapshot: data.snapshotId, works: data.result.items.length, chapters };
      };
      const initial = await readActive();
      expect(initial).toMatchObject({ snapshot: slotA.snapshot, works: 1, chapters: [{ source_id: "shinigami", source_chapter_id: "chapter-shinigami", language: "id" }] });
      expect(await switchPointer("0".repeat(64), slotB.snapshot)).toBe(0);
      expect(await readActive()).toEqual(initial);
      expect(await switchPointer(slotA.snapshot, slotB.snapshot)).toBe(1);
      expect(await readActive()).toMatchObject({ snapshot: slotB.snapshot, works: 1, chapters: [{ source_id: "mangadex", source_chapter_id: "chapter-mangadex", language: "id" }] });

      session.current = a;
      await writeCanonicalPreferredSource(uid, workId, "mangadex");
      expect((await readCanonicalPreferredSources(uid))[workId]).toBe("mangadex");

      expect(await switchPointer(slotB.snapshot, slotA.snapshot)).toBe(1);
      expect(await readActive()).toEqual(initial);
      session.current = b;
      expect(b.auth.currentUser?.uid).toBe(uid);
      expect((await readCanonicalPreferredSources(uid))[workId]).toBe("mangadex");
    } finally {
      redis?.disconnect();
      dbA.close();
      dbB.close();
    }
  }, 30000);

  it("allows an owner 40-key preference document and rejects a 41-key document under firestore.rules",async()=>{
    const makeKeys=(count:number)=>Object.fromEntries(Array.from({length:count},(_,idx)=>[`k${String(idx+1).padStart(2,"0")}`,idx+1]));
    const boundedRef=doc(a.db,"users",uid,"preferences","boundedDoc");
    const oversizedRef=doc(a.db,"users",uid,"preferences","oversizedDoc");
    await expect(setDoc(boundedRef,makeKeys(40))).resolves.toBeUndefined();
    const snap=await getDocFromServer(boundedRef);
    expect(Object.keys(snap.data()??{})).toHaveLength(40);
    await expect(setDoc(oversizedRef,makeKeys(41))).rejects.toMatchObject({code:"permission-denied"});
  },30000);
});
