import { randomUUID, timingSafeEqual } from 'node:crypto'
import { allowedLocations, bulkPutAway, draftPatch, finalizeDraft, same, isDraftEntries, type DraftEntries } from '../../src/pantry-draft.js'
import type { PantryItem } from '../../src/model.js'
export const authorized=(header:unknown,key:string)=>/^[a-f0-9]{64}$/.test(key)&&typeof header==='string'&&/^Bearer [a-f0-9]{64}$/.test(header)&&timingSafeEqual(Buffer.from(header.slice(7)),Buffer.from(key))
export const publicItem=(item:PantryItem)=>({id:item.id,name:item.name,amount:item.amount,unit:item.unit,confirmed:item.confirmed,location:item.location??null,expiresAt:item.expiresAt??null})
// Read-only view, with explicit location and bounded results. Counts always
// describe all matches, not just the bounded list returned to the assistant.
export function inventoryRead(items:PantryItem[],op:'inventory'|'pending',q:string,location:string,limit:number){
 const scoped=items.filter(i=>(op==='inventory'||!i.confirmed)&&(!q||i.name.toLowerCase().includes(q))&&(!location||String(i.location||'').toLowerCase()===location||String(i.location||'').toLowerCase().startsWith(location+' ')))
 const byLocation:Record<string,number>=Object.create(null)
 for(const i of scoped){const label=i.location||'Unassigned';byLocation[label]=(byLocation[label]||0)+1}
 return {items:scoped.slice(0,limit).map(publicItem),total:scoped.length,truncated:scoped.length>limit,byLocation}
}
export function snapshotPreview(pantry:PantryItem[],items:PantryItem[]){
 const finished=finalizeDraft(pantry,items)
 const previous=new Map(pantry.map(i=>[i.id,i])), next=new Map(finished.pantry.map(i=>[i.id,i]))
 const added=finished.pantry.filter(i=>!previous.has(i.id)).map(publicItem)
 const removed=pantry.filter(i=>!next.has(i.id)).map(publicItem)
 const changed=finished.pantry.filter(i=>previous.has(i.id)&&!same(previous.get(i.id),i)).map(publicItem)
 return {finished,added,removed,changed,remaining:Object.keys(finished.remaining).length,total:finished.pantry.length}
}
export function draftAction(items:PantryItem[],body:unknown):{changes:DraftEntries,items:ReturnType<typeof publicItem>[]} {
 if(!body||typeof body!=='object'||Array.isArray(body))throw Error('Invalid operation')
 const p=body as {op?:string;ids?:string[];location?:string;expiresAt?:string;revision?:number;householdRevision?:number;name?:string;amount?:number;unit?:string}
 if(p.op==='add_pending'){
  if(Object.keys(p).some(k=>!['op','revision','householdRevision','name','amount','unit'].includes(k))||typeof p.name!=='string'||!p.name.trim()||p.name.length>240||typeof p.amount!=='number'||!Number.isFinite(p.amount)||p.amount<=0||p.amount>10000||typeof p.unit!=='string'||!p.unit.trim()||p.unit.length>60)throw Error('Provide a grocery name, positive amount and unit')
  const item:PantryItem={id:'tello-'+randomUUID(),name:p.name.trim(),amount:p.amount,unit:p.unit.trim(),confirmed:false}
  return {changes:{[item.id]:item},items:[publicItem(item)]}
 }
 if(!Number.isSafeInteger(p.revision)||Number(p.revision)<1||!Array.isArray(p.ids)||p.ids.length<1||p.ids.length>50||p.ids.some(x=>typeof x!=='string'||x.length>120)||new Set(p.ids).size!==p.ids.length||p.ids.some(id=>!items.some(i=>i.id===id)))throw Error('Use current revision and exact distinct item IDs')
 const ids=new Set(p.ids);let next:PantryItem[]
 if(p.op==='bulk_putaway'){
  if(Object.keys(p).some(k=>!['op','ids','location','revision'].includes(k))||typeof p.location!=='string'||!allowedLocations.includes(p.location))throw Error('Invalid location or arguments')
  if(items.some(i=>ids.has(i.id)&&i.confirmed))throw Error('Some items are already checked; refresh the waiting list')
  next=bulkPutAway(items,p.ids,p.location)
 }else if(p.op==='remove_item'){
  if(Object.keys(p).some(k=>!['op','ids','revision','householdRevision'].includes(k)))throw Error('Invalid removal arguments')
  return {changes:Object.fromEntries(p.ids.map(id=>[id,null])),items:items.filter(i=>ids.has(i.id)).map(publicItem)}
 }else if(p.op==='set_expiry'){
  if(Object.keys(p).some(k=>!['op','ids','expiresAt','revision'].includes(k))||typeof p.expiresAt!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(p.expiresAt)||isNaN(Date.parse(p.expiresAt))||new Date(p.expiresAt).toISOString().slice(0,10)!==p.expiresAt)throw Error('Invalid expiration date')
  next=items.map(i=>ids.has(i.id)?{...i,expiresAt:p.expiresAt}:i)
 }else throw Error('Action not allowlisted')
 const changes=draftPatch(items,next);if(!isDraftEntries(changes))throw Error('Invalid resulting item')
 return {changes,items:next.filter(i=>ids.has(i.id)).map(publicItem)}
}
