import {createHash} from "node:crypto";
import {ensureRedisReady,isRedisConfigured,isRedisCommandAllowed,redis} from "@/server/lib/cache/redis";
import {logger} from "@/shared/logger";
import {catalogSlots,selectCatalogSlot,resolveCatalogPointerKey,type CatalogSlot} from "./catalog-slots.mjs";

let observed:{key:string;until:number;slot:CatalogSlot|null}|undefined;
let flight:{key:string;promise:Promise<CatalogSlot|null>}|undefined;
export function isTursoCatalogConfigured(){return catalogSlots(process.env)!==null;}
export function resetCatalogPointerForTests(){observed=undefined;flight=undefined;}
export async function currentTursoCatalog():Promise<CatalogSlot|null>{
  const slots=catalogSlots(process.env);
  if(!slots)return null;
  if(!slots.pointer)return slots.primary;
  const pointerKey=resolveCatalogPointerKey(process.env);
  if(!pointerKey)return null;
  if(!isRedisConfigured||!isRedisCommandAllowed())return null;
  const key=createHash("sha256").update(JSON.stringify({pointerKey,slots})).digest("hex");
  const now=Date.now();
  if(observed?.key===key&&observed.until>now)return observed.slot;
  if(flight?.key===key)return flight.promise;
  const promise=(async()=>{
    let slot:CatalogSlot|null=null;
    try{
      if(typeof ensureRedisReady==="function")await ensureRedisReady();
      slot=selectCatalogSlot(slots,await redis.get(pointerKey));
    }catch(error){
      logger.warn("Failed to read Turso catalog pointer from Redis",{
        pointerKey,
        error:error instanceof Error?error.message:String(error),
      });
    }
    observed={key,until:Date.now()+(slot?30000:5000),slot};
    return slot;
  })();
  flight={key,promise};
  try{return await promise;}finally{if(flight?.promise===promise)flight=undefined;}
}
