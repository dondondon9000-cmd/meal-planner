import {createHash,createHmac,timingSafeEqual} from 'node:crypto'
const ops=['bulk_putaway','putaway_save','intake_save','quantity_save','batch_save','set_expiry','add_pending','remove_item','confirm_snapshot','save_recipe']
export const validRevision=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1
export function canonical(x:unknown):string {
 if(Array.isArray(x))return '['+x.map(canonical).join(',')+']'
 if(x&&typeof x==='object')return '{'+Object.keys(x).sort().filter(k=>(x as Record<string,unknown>)[k]!==undefined).map(k=>JSON.stringify(k)+':'+canonical((x as Record<string,unknown>)[k])).join(',')+'}'
 return JSON.stringify(x)??'null'
}
export const digest=(x:unknown)=>createHash('sha256').update(canonical(x)).digest('hex')
export function validLegacyBody(body:unknown):boolean{
 if(!body||typeof body!=='object'||Array.isArray(body))return false
 const b=body as Record<string,unknown>
 return ops.includes(String(b.op))&&validRevision(b.householdRevision)&&(b.op==='save_recipe'?typeof b.recipeDigest==='string'&&/^[a-f0-9]{64}$/.test(b.recipeDigest):validRevision(b.revision))
}
export function verifyLegacyProof(body:unknown,header:unknown,key:string,now=Date.now()):boolean{
 if(!validLegacyBody(body)||!/^[a-f0-9]{64}$/.test(key)||typeof header!=='string'||header.length>200)return false
 const m=header.match(/^v1\.(\d{13})\.([a-zA-Z0-9_-]{16,90})\.([a-f0-9]{64})$/)
 if(!m)return false
 const expires=Number(m[1]);if(expires<=now||expires>now+60_000)return false
 const expected=createHmac('sha256',key).update('tello-legacy-confirmed:v1:'+m[1]+':'+m[2]+':'+canonical(body)).digest('hex')
 return timingSafeEqual(Buffer.from(expected),Buffer.from(m[3]))
}
