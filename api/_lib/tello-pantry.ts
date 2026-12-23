import { timingSafeEqual } from 'node:crypto'
import { allowedLocations, bulkPutAway, draftPatch, isDraftEntries, type DraftEntries } from '../../src/pantry-draft.js'
import type { PantryItem } from '../../src/model.js'
export const authorized=(header:unknown,key:string)=>/^[a-f0-9]{64}$/.test(key)&&typeof header==='string'&&/^Bearer [a-f0-9]{64}$/.test(header)&&timingSafeEqual(Buffer.from(header.slice(7)),Buffer.from(key))
export const publicItem=(item:PantryItem)=>({id:item.id,name:item.name,amount:item.amount,unit:item.unit,confirmed:item.confirmed,location:item.location??null,expiresAt:item.expiresAt??null})
export function draftAction(items:PantryItem[],body:unknown):{changes:DraftEntries,items:ReturnType<typeof publicItem>[]} {
 if(!body||typeof body!=='object'||Array.isArray(body))throw Error('Invalid operation')
 const p=body as {op?:string;ids?:string[];location?:string;expiresAt?:string;revision?:number}
 if(!Number.isSafeInteger(p.revision)||Number(p.revision)<1||!Array.isArray(p.ids)||p.ids.length<1||p.ids.length>50||p.ids.some(x=>typeof x!=='string'||x.length>120)||new Set(p.ids).size!==p.ids.length||p.ids.some(id=>!items.some(i=>i.id===id)))throw Error('Use current revision and exact distinct item IDs')
 const ids=new Set(p.ids);let next:PantryItem[]
 if(p.op==='bulk_putaway'){
  if(Object.keys(p).some(k=>!['op','ids','location','revision'].includes(k))||typeof p.location!=='string'||!allowedLocations.includes(p.location))throw Error('Invalid location or arguments')
  if(items.some(i=>ids.has(i.id)&&i.confirmed))throw Error('Some items are already checked; refresh the waiting list')
  next=bulkPutAway(items,p.ids,p.location)
 }else if(p.op==='set_expiry'){
  if(Object.keys(p).some(k=>!['op','ids','expiresAt','revision'].includes(k))||typeof p.expiresAt!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(p.expiresAt)||isNaN(Date.parse(p.expiresAt))||new Date(p.expiresAt).toISOString().slice(0,10)!==p.expiresAt)throw Error('Invalid expiration date')
  next=items.map(i=>ids.has(i.id)?{...i,expiresAt:p.expiresAt}:i)
 }else throw Error('Action not allowlisted')
 const changes=draftPatch(items,next);if(!isDraftEntries(changes))throw Error('Invalid resulting item')
 return {changes,items:next.filter(i=>ids.has(i.id)).map(publicItem)}
}
