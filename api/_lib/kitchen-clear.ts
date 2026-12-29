import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto'
import {digest} from './tello-legacy-proof.js'
import {applyDraft,type DraftEntries} from '../../src/pantry-draft.js'
import {validatePantryReadSnapshot,type PantryReadSnapshot} from './tello-pantry.js'
export type ClearScope='placed_only'|'all_inventory'
const scopes=(x:unknown):x is ClearScope=>x==='placed_only'||x==='all_inventory'
export function clearPlan(input:unknown,scope:ClearScope){
 if(!scopes(scope))throw Error('Select which inventory to remove')
 const s=validatePantryReadSnapshot(input),visible=applyDraft(s.pantry,s.entries)
 const needsLocation=(i:typeof visible[number])=>!i.confirmed||!i.location
 const visibleIds=new Set(visible.map(i=>i.id)),hidden=s.pantry.filter(i=>!visibleIds.has(i.id))
 const selected=visible.filter(i=>scope==='all_inventory'||!needsLocation(i)),keep=new Set(visible.filter(i=>scope==='placed_only'&&needsLocation(i)).map(i=>i.id))
 if(scope==='placed_only'){for(const i of hidden)keep.add(i.id);for(const [id,item] of Object.entries(s.entries))if(item===null)keep.add(id)}
 const pantry=s.pantry.filter(i=>keep.has(i.id)),entries=Object.fromEntries(Object.entries(s.entries).filter(([id])=>keep.has(id))) as DraftEntries
 const locations:Record<string,number>=Object.create(null)
 for(const i of selected){const location=needsLocation(i)?'Needs a Location':i.location!;locations[location]=(locations[location]||0)+1}
 const hiddenCount=scope==='all_inventory'?hidden.length:0,markerCount=scope==='all_inventory'?Object.entries(s.entries).filter(([id,item])=>item===null&&!s.pantry.some(i=>i.id===id)).length:0
 if(hiddenCount)locations['Previously removed in draft']=hiddenCount
 return {scope,count:selected.length+hiddenCount,hiddenCount,markerCount,resultDigest:digest({pantry,entries}),waitingCount:visible.filter(needsLocation).length,locations,revision:s.revision,householdRevision:s.householdRevision,digest:digest({pantry:s.pantry,entries:s.entries}),before:s,pantry,entries}
}
const encode=(p:unknown)=>Buffer.from(JSON.stringify(p)).toString('base64url')
const sign=(p:string,key:string)=>createHmac('sha256',key).update('hearth-clear-kitchen-v1:'+p).digest('hex')
const digestLocations=(locations:Record<string,number>,key:string)=>sign(digest(locations),key)
export function clearPreview(input:unknown,scope:ClearScope,key:string,now=Date.now()){
 if(!key)throw Error('Confirmation unavailable');const p=clearPlan(input,scope)
 const {count,waitingCount,locations,householdRevision,revision,digest,resultDigest,hiddenCount,markerCount}=p
 const claim={version:2,id:randomUUID(),scope,householdRevision,revision,digest,resultDigest,count,locationsDigest:digestLocations(locations,key),hiddenCount,markerCount,expires:now+120000}
 const payload=encode(claim)
 return {count,waitingCount,hiddenCount,markerCount,locations,scope,householdRevision,revision,previewId:claim.id,token:payload+'.'+sign(payload,key),expires:claim.expires}
}
export function readClearClaim(token:unknown,key:string){
 if(!key||typeof token!=='string'||token.length>1500)throw Error('Fresh review required')
 const [payload,signature,...extra]=token.split('.')
 if(extra.length||!payload||!signature||!/^[a-f0-9]{64}$/.test(signature)||!timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(sign(payload,key),'hex')))throw Error('Fresh review required')
 const c=JSON.parse(Buffer.from(payload,'base64url').toString())
 if(c.version!==2||!scopes(c.scope)||typeof c.id!=='string'||!(/^[a-f0-9-]{36}$/).test(c.id)||!Number.isSafeInteger(c.expires))throw Error('Fresh review required')
 return c
}
export function pinnedClearPlan(input:PantryReadSnapshot,token:unknown,key:string,now=Date.now()){
 const c=readClearClaim(token,key);if(c.expires<=now||c.expires>now+120000)throw Error('Fresh review required')
 const p=clearPlan(input,c.scope)
 if(!p.count||p.revision!==c.revision||p.householdRevision!==c.householdRevision||p.digest!==c.digest||p.resultDigest!==c.resultDigest||p.count!==c.count||p.hiddenCount!==c.hiddenCount||p.markerCount!==c.markerCount||digestLocations(p.locations,key)!==c.locationsDigest)throw Error('Inventory changed; request a new review')
 return {...p,id:c.id,expires:c.expires}
}
