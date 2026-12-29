import { pantryLocationsByZone, type PantryItem } from './model.js'
export type DraftEntries = Record<string, PantryItem|null>
export type DraftSnapshot = { entries: DraftEntries; revision: number; clearEpoch?: number }
export const emptyDraft: DraftSnapshot = { entries: {}, revision: 0 }
export const allowedLocations = Object.values(pantryLocationsByZone).flat()
const canonical=(value:unknown):unknown=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)])):value
export const same = (a: unknown,b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
export function applyDraft(pantry: PantryItem[], entries: DraftEntries): PantryItem[] {
  const map = new Map(pantry.map(i => [i.id,i]))
  for(const [id,item] of Object.entries(entries)) { if(item===null)map.delete(id);else map.set(id,item) }
  return [...map.values()]
}
export function draftPatch(previous: PantryItem[], next: PantryItem[]): DraftEntries {
  const before = new Map(previous.map(i=>[i.id,i])), after = new Map(next.map(i=>[i.id,i]))
  return Object.fromEntries([...new Set([...before.keys(),...after.keys()])].filter(id=>!same(before.get(id),after.get(id))).map(id=>[id,after.get(id)??null]))
}
export function finalizeDraft(pantry: PantryItem[], draft: PantryItem[]) {
  const oldIds=new Set(pantry.map(x=>x.id))
  return { pantry:draft.filter(x=>x.confirmed), remaining:Object.fromEntries(draft.filter(x=>!x.confirmed&&!oldIds.has(x.id)).map(x=>[x.id,x])) as DraftEntries }
}
export function bulkPutAway(draft: PantryItem[], ids:string[], location:string): PantryItem[] {
  if(!allowedLocations.includes(location)||!ids.length||new Set(ids).size!==ids.length||ids.some(id=>!draft.some(i=>i.id===id)))throw Error('Choose valid items and a location.')
  const selected=new Set(ids)
  return draft.map(i=>selected.has(i.id)?{...i,location,confirmed:true}:i)
}
export function conflictingIds(remote: DraftEntries, base: DraftEntries, pending: DraftEntries): string[] {
  return Object.keys(pending).filter(id=>!same(remote[id],base[id])&&!same(remote[id],pending[id]))
}
export function removeAcknowledged(pending: DraftEntries, sent: DraftEntries): DraftEntries {
  return Object.fromEntries(Object.entries(pending).filter(([id,v])=>!Object.hasOwn(sent,id)||!same(v,sent[id])))
}
export function isDraftEntries(value:unknown): value is DraftEntries {
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length>500)return false
 return Object.entries(value).every(([id,item])=>{
  if(!/^[a-zA-Z0-9_-]{1,120}$/.test(id)||['__proto__','constructor','prototype'].includes(id))return false
  if(item===null)return true
  if(!item||typeof item!=='object'||Array.isArray(item))return false
  const i=item as PantryItem
  return Object.keys(i).every(k=>['id','name','amount','unit','confirmed','expiresAt','fullness','note','location'].includes(k))&&i.id===id&&typeof i.name==='string'&&i.name.length<=240&&typeof i.amount==='number'&&Number.isFinite(i.amount)&&i.amount>=0&&typeof i.unit==='string'&&i.unit.length<=60&&typeof i.confirmed==='boolean'&&(!i.fullness||['full','three_quarters','half','quarter','low'].includes(i.fullness))&&(!i.location||allowedLocations.includes(i.location))&&(!i.expiresAt||(/^\d{4}-\d{2}-\d{2}$/.test(i.expiresAt)&&!isNaN(Date.parse(i.expiresAt))&&new Date(i.expiresAt).toISOString().slice(0,10)===i.expiresAt))&&(!i.note||(typeof i.note==='string'&&i.note.length<=1000))
 })
}
