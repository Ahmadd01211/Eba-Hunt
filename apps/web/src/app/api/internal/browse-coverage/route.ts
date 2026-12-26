import { createHash, timingSafeEqual } from "node:crypto";
import { createEbayClient, EbayError } from "@/lib/ebay-client";
import { reserveEbayQuota } from "@/lib/ebay-categories";
import { database } from "@/lib/search-repository";

export const maxDuration = 120;

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  const digest = (v: string) => createHash("sha256").update(v).digest();
  if (secret.length < 32 || !timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest("Bearer " + secret))) {
    return new Response(null, {status:401});
  }
  const {EBAY_CLIENT_ID, EBAY_CLIENT_SECRET} = process.env;
  if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET) return new Response(null,{status:503});
  const {rows} = await database().query<{item_id:string;marketplace:string;destination_zip:string;variant:boolean}>(`
    SELECT item_id,marketplace,destination_zip, (listing_json->'unresolved_fields') ? 'variant_price' AS variant
    FROM marketplace_offers ORDER BY marketplace,item_id LIMIT 89
  `);
  const counts:Record<string,number> = {};
  const add = (key:string) => {counts[key] = (counts[key] ?? 0)+1};
  const client = createEbayClient(EBAY_CLIENT_ID,EBAY_CLIENT_SECRET,async (input,init)=>{
    add(String(input).includes("/oauth2/")?"oauth":"details");
    const result=await fetch(input,init);
    add("http"+result.status);
    return result;
  });
  const deadline=Date.now()+95000;
  let stop=false;
  const field=(name:string,values:unknown[])=>{
    const nums=values.filter((x): x is number=>typeof x==="number" && Number.isFinite(x) && x>=0);
    if(nums.length){add(name);add(name+(nums.some(n=>n>0)?"Positive":"Zero"))}
  };
  for (const row of rows) {
    if(stop || Date.now()>deadline)break;
    if(row.variant)add("variant");
    try {
      const item=await client.legacyDetails({marketplace:row.marketplace,destinationZip:row.destination_zip},row.item_id,async()=>{
        await reserveEbayQuota("browse-coverage");
        add("reserved");
      });
      add("returned");
      if(item.itemId!=="v1|"+row.item_id+"|0")add("nonStandard");
      const av=Array.isArray(item.estimatedAvailabilities)?item.estimatedAvailabilities:[];
      if(av.length)add("availability");
      if(av.some(a=>a?.estimatedAvailabilityStatus))add("status");
      if(av.some(a=>a?.availabilityThreshold!=null))add("threshold");
      for(const key of ["estimatedSoldQuantity","estimatedRemainingQuantity","estimatedAvailableQuantity"])field(key,av.map(a=>a?.[key]));
      if(av.some(a=>typeof a?.estimatedSoldQuantity==="number" && a.estimatedSoldQuantity>=0) && !row.variant)add("nonvariantSold");
      field("watchCount",[item.watchCount]);
      field("bidCount",[item.bidCount]);
      if(item.itemCreationDate)add("creationDate");
      if(item.itemOriginDate)add("originDate");
      if((item.price as {value?:unknown} | undefined)?.value!=null)add("price");
    }catch(error){
      add(row.variant?"variantFailure":"failure");
      if(error instanceof EbayError && error.status===429){stop=true;add("limited")}
      if(error instanceof EbayError && error.message.startsWith("category_redis")){stop=true;add("redis")}
    }
  }
  return Response.json({size:rows.length,counts},{headers:{"Cache-Control":"no-store"}});
}
