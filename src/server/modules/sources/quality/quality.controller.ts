import { NextRequest, NextResponse } from "next/server";
import { checkRateLimitPolicy, createRateLimitRejection, applyRateLimitHeaders } from "@/server/lib/security/rate-limit";
import { getRequestReadOptions } from "@/server/common/http/request-read-options";
import type { SharedChapterEvidence } from "@/shared/lib/source-quality";
import { qualitySchema } from "./quality.schema";
import { getSharedQualityEvidence } from "./quality.service";

async function boundedBody(request:NextRequest){
  const reader=request.body?.getReader();
  if(!reader)throw Error("Missing body");
  let size=0,text="";
  const decoder=new TextDecoder();
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;if(size>4096)throw Error("Body too large");
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function postQuality(request:NextRequest){
  const limit=await checkRateLimitPolicy(request,"publicSearch");
  if(!limit.success)return createRateLimitRejection(limit);
  const respond=(data:SharedChapterEvidence,status=200)=>applyRateLimitHeaders(
    NextResponse.json({data},{status,headers:{"Cache-Control":"private, no-store"}}),limit);
  let raw:unknown;
  try{raw=await boundedBody(request);}catch{return respond({},400);}
  const parsed=qualitySchema.safeParse(raw);
  if(!parsed.success)return respond({},400);
  try { return respond(await getSharedQualityEvidence(parsed.data, getRequestReadOptions(request))); } catch { return respond({}); }
}
