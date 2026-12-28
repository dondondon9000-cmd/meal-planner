import { randomUUID, timingSafeEqual } from 'node:crypto'
import { allowedLocations, applyDraft, bulkPutAway, draftPatch, finalizeDraft, same, isDraftEntries, type DraftEntries } from '../../src/pantry-draft.js'
import type { PantryItem } from '../../src/model.js'
export const authorized=(header:unknown,key:string)=>/^[a-f0-9]{64}$/.test(key)&&typeof header==='string'&&/^Bearer [a-f0-9]{64}$/.test(header)&&timingSafeEqual(Buffer.from(header.slice(7)),Buffer.from(key))
export const publicItem=(item:PantryItem)=>({id:item.id,name:item.name,amount:item.amount,unit:item.unit,confirmed:item.confirmed,location:item.location??null,expiresAt:item.expiresAt??null})
// Read-only inventory selection. "saved" names the persisted official snapshot;
// "draft" overlays pending edits, including checked items not yet finalized;
// "waiting" contains only unchecked rows in that overlay. Never infer a saved
// scope from the checked flag or a draft scope from an absent location.
export type PantryScope='saved'|'draft'|'waiting'|'needs_location'
export type InventoryQuery={scope:PantryScope;q:string;location:string;limit:number}
export type PantryReadSnapshot={pantry:PantryItem[];entries:DraftEntries;revision:number;householdRevision:number}
const zones=['pantry','fridge','deep freezer','deep freezer 1','deep freezer 2','cabinet','spice shelf','unassigned']
const aliases:Record<string,string>={refrigerator:'fridge',freezer:'deep freezer',cabinets:'cabinet','unassigned location':'unassigned'}
function locationKey(value:string){const key=value.trim().toLowerCase();return Object.hasOwn(aliases,key)?aliases[key]:key}
const validRev=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=1
export function parseInventoryQuery(raw:Record<string,unknown>):InventoryQuery {
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!['op','scope','q','location','limit'].includes(k)))throw Error('Unexpected inventory read parameter')
 if(raw.op!=='inventory'&&raw.op!=='pending')throw Error('Unknown inventory operation')
 // Keep legacy inventory-without-scope draft semantics for older mutation
 // previews. Updated clients must request scope=saved explicitly.
 const scope=raw.scope===undefined?(raw.op==='pending'?'waiting':'draft'):raw.scope
 if((scope!=='saved'&&scope!=='draft'&&scope!=='waiting'&&scope!=='needs_location')||(raw.op==='pending'&&scope!=='waiting'))throw Error('Invalid or contradictory inventory scope')
 if(raw.q!==undefined&&(typeof raw.q!=='string'||raw.q.length>120))throw Error('Invalid inventory search')
 if(raw.location!==undefined&&(typeof raw.location!=='string'||raw.location.length>60))throw Error('Invalid inventory location')
 const location=locationKey(typeof raw.location==='string'?raw.location:'')
 if(location&&!zones.includes(location)&&!allowedLocations.some(x=>x.toLowerCase()===location))throw Error('Unrecognized inventory location')
 if(raw.limit!==undefined&&(typeof raw.limit!=='string'||!/^\d{1,3}$/.test(raw.limit)||Number(raw.limit)<1||Number(raw.limit)>200))throw Error('Invalid inventory limit')
 return {scope,q:typeof raw.q==='string'?raw.q.trim().toLowerCase():'',location,limit:raw.limit===undefined?50:Number(raw.limit)}
}
// Official inventory does not depend on whether the separate draft exists.
function validateSavedPantry(input:unknown):{pantry:PantryItem[];householdRevision:number} {
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Pantry snapshot unavailable')
 const x=input as Partial<PantryReadSnapshot>
 if(!validRev(x.householdRevision)||!Array.isArray(x.pantry))throw Error('Invalid saved pantry snapshot')
 const ids=new Set<string>()
 for(const item of x.pantry){
  if(!item||typeof item.id!=='string'||ids.has(item.id)||!isDraftEntries({[item.id]:item})||!item.name.trim()||!item.unit.trim())throw Error('Invalid saved pantry item')
  ids.add(item.id)
 }
 return {pantry:x.pantry,householdRevision:x.householdRevision}
}
// Draft and mutation operations require both revisions and all draft records.
export function validatePantryReadSnapshot(input:unknown):PantryReadSnapshot {
 const saved=validateSavedPantry(input)
 const x=input as Partial<PantryReadSnapshot>
 if(!validRev(x.revision)||!isDraftEntries(x.entries))throw Error('Invalid draft pantry snapshot')
 for(const item of Object.values(x.entries))if(item!==null&&(!item.name.trim()||!item.unit.trim()))throw Error('Invalid draft pantry item')
 return {...saved,entries:x.entries,revision:x.revision}
}
function locationMatches(item:PantryItem,location:string){
 const label=String(item.location||'').toLowerCase(),key=locationKey(location)
 return !key||(key==='unassigned'?!label:label===key||label.startsWith(key+' '))
}
// Counts describe all matching records within the selected list, not
// just the bounded returned item names. Units/quantities stay on each row.
export function inventoryRead(items:PantryItem[],op:'inventory'|'pending',q:string,location:string,limit:number){
 const scoped=items.filter(i=>(op==='inventory'||i.confirmed===false)&&(!q||i.name.toLowerCase().includes(q))&&locationMatches(i,location))
 const byLocation:Record<string,number>=Object.create(null)
 for(const i of scoped){const label=i.location||'Unassigned';byLocation[label]=(byLocation[label]||0)+1}
 const confirmed=scoped.filter(i=>i.confirmed).length
 return {items:scoped.slice(0,limit).map(publicItem),total:scoped.length,truncated:scoped.length>limit,byLocation,summary:{confirmed,unconfirmed:scoped.length-confirmed}}
}
export function projectInventoryRead(input:unknown,q:InventoryQuery){
 if(q.scope==='saved'){
  const {pantry,householdRevision}=validateSavedPantry(input)
  let revision:number|null=null
  try{revision=validatePantryReadSnapshot(input).revision}catch{/* Draft unavailable; official rows remain authoritative. */}
  return {scope:q.scope,revision,draftRevision:revision,draftAvailable:revision!==null,householdRevision,...inventoryRead(pantry,'inventory',q.q,q.location,q.limit)}
 }
 const {pantry,entries,revision,householdRevision}=validatePantryReadSnapshot(input)
 const rows=applyDraft(pantry,entries);return {scope:q.scope,revision,draftRevision:revision,draftAvailable:true,householdRevision,...inventoryRead(q.scope==='needs_location'?rows.filter(i=>!i.confirmed||!i.location):rows,q.scope==='waiting'?'pending':'inventory',q.q,q.location,q.limit)}
}
// Every confirmed private write requires both current revisions; legacy draft-only writes fail closed.
export function matchesPantryRevisions(body:unknown,draftRevision:number,householdRevision:number):boolean{
 if(!body||typeof body!=='object'||Array.isArray(body))return false
 const b=body as {op?:string;revision?:number;householdRevision?:number}
 if(!validRev(b.revision)||!validRev(draftRevision)||!validRev(householdRevision)||b.revision!==draftRevision)return false
 return validRev(b.householdRevision)&&b.householdRevision===householdRevision
}
export function snapshotPreview(pantry:PantryItem[],items:PantryItem[]){
 const finished=finalizeDraft(pantry,items)
 const previous=new Map(pantry.map(i=>[i.id,i])), next=new Map(finished.pantry.map(i=>[i.id,i]))
 const added=finished.pantry.filter(i=>!previous.has(i.id)).map(publicItem)
 const removed=pantry.filter(i=>!next.has(i.id)).map(publicItem)
 const changed=finished.pantry.filter(i=>previous.has(i.id)&&!same(previous.get(i.id),i)).map(publicItem)
 const changedBefore=changed.map(i=>publicItem(previous.get(i.id)!))
 // Private notes/fullness are not exposed by this legacy projection. Do not
 // silently confirm edits we cannot show in the exact Tello preview.
 const hiddenChange=finished.pantry.some(i=>{const old=previous.get(i.id);return (old?.note??null)!==(i.note??null)||(old?.fullness??null)!==(i.fullness??null)})||pantry.some(i=>!next.has(i.id)&&(i.note!=null||i.fullness!=null))
 return {finished,added,removed,changed,changedBefore,hiddenChange,remaining:Object.keys(finished.remaining).length,total:finished.pantry.length}
}
export function draftAction(items:PantryItem[],body:unknown):{changes:DraftEntries,items:ReturnType<typeof publicItem>[]} {
 if(!body||typeof body!=='object'||Array.isArray(body))throw Error('Invalid operation')
 const p=body as {op?:string;ids?:string[];location?:string;expiresAt?:string;revision?:number;householdRevision?:number;name?:string;amount?:number;unit?:string}
 if(p.op==='add_pending'){
  if(Object.keys(p).some(k=>!['op','revision','householdRevision','name','amount','unit','expiresAt'].includes(k))||typeof p.name!=='string'||!p.name.trim()||p.name.length>240||typeof p.amount!=='number'||!Number.isFinite(p.amount)||p.amount<=0||p.amount>10000||typeof p.unit!=='string'||!p.unit.trim()||p.unit.length>60)throw Error('Provide a grocery name, positive amount and unit')
  if(p.expiresAt!==undefined&&(typeof p.expiresAt!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(p.expiresAt)||isNaN(Date.parse(p.expiresAt))||new Date(p.expiresAt).toISOString().slice(0,10)!==p.expiresAt))throw Error('Provide a valid expiration date');
  const item:PantryItem={id:'tello-'+randomUUID(),name:p.name.trim(),amount:p.amount,unit:p.unit.trim(),confirmed:false,...(p.expiresAt!==undefined?{expiresAt:p.expiresAt}:{})}
  return {changes:{[item.id]:item},items:[publicItem(item)]}
 }
 if(!Number.isSafeInteger(p.revision)||Number(p.revision)<1||!Array.isArray(p.ids)||p.ids.length<1||p.ids.length>50||p.ids.some(x=>typeof x!=='string'||x.length>120)||new Set(p.ids).size!==p.ids.length||p.ids.some(id=>!items.some(i=>i.id===id)))throw Error('Use current revision and exact distinct item IDs')
 const ids=new Set(p.ids);let next:PantryItem[]
 if(p.op==='bulk_putaway'){
  if(Object.keys(p).some(k=>!['op','ids','location','revision','householdRevision'].includes(k))||typeof p.location!=='string'||!allowedLocations.includes(p.location))throw Error('Invalid location or arguments')
  if(items.some(i=>ids.has(i.id)&&i.confirmed))throw Error('Some items are already checked; refresh the waiting list')
  next=bulkPutAway(items,p.ids,p.location)
 }else if(p.op==='remove_item'){
  if(Object.keys(p).some(k=>!['op','ids','revision','householdRevision'].includes(k)))throw Error('Invalid removal arguments')
  return {changes:Object.fromEntries(p.ids.map(id=>[id,null])),items:items.filter(i=>ids.has(i.id)).map(publicItem)}
 }else if(p.op==='set_expiry'){
  if(Object.keys(p).some(k=>!['op','ids','expiresAt','revision','householdRevision'].includes(k))||typeof p.expiresAt!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(p.expiresAt)||isNaN(Date.parse(p.expiresAt))||new Date(p.expiresAt).toISOString().slice(0,10)!==p.expiresAt)throw Error('Invalid expiration date')
  next=items.map(i=>ids.has(i.id)?{...i,expiresAt:p.expiresAt}:i)
 }else throw Error('Action not allowlisted')
 const changes=draftPatch(items,next);if(!isDraftEntries(changes))throw Error('Invalid resulting item')
 return {changes,items:next.filter(i=>ids.has(i.id)).map(publicItem)}
}

// Save exactly the approved IDs, never the whole overlay. Existing official
// items retain unrelated draft edits; newly added rows become official.
export function scopedPutaway(pantry:PantryItem[],entries:DraftEntries,body:unknown){
 const b=body as {op?:string;ids?:string[];location?:string;revision?:number;householdRevision?:number;expiresAt?:string};
 if(!b||b.op!=='putaway_save'||Object.keys(b).some(k=>!['op','ids','location','revision','householdRevision','expiresAt'].includes(k))||!Array.isArray(b.ids)||b.ids.length<1||b.ids.length>50||b.ids.some(x=>typeof x!=='string'||x.length>120)||new Set(b.ids).size!==b.ids.length||typeof b.location!=='string'||!allowedLocations.includes(b.location))throw Error('Choose exact distinct items and a valid shelf');
 if(b.expiresAt!==undefined&&(typeof b.expiresAt!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(b.expiresAt)||isNaN(Date.parse(b.expiresAt))||new Date(b.expiresAt).toISOString().slice(0,10)!==b.expiresAt||b.ids.length!==1))throw Error('Provide one exact item and valid expiration date');
 const current=applyDraft(pantry,entries),saved=new Map(pantry.map(i=>[i.id,i])),remaining={...entries};
 for(const id of b.ids){
  const item=current.find(i=>i.id===id);if(!item||item.confirmed&&item.location)throw Error('The exact item is not waiting or missing a shelf');
  const old=saved.get(id);if(old&&(old.name!==item.name||old.amount!==item.amount||old.unit!==item.unit))throw Error('This item has conflicting manual name, quantity or unit edits. Review them before saving its shelf.');if(!old&&(item.note!=null||item.fullness!=null))throw Error('Review this new item and its additional details manually before saving');
  const update={location:b.location,confirmed:true,...(b.expiresAt!==undefined?{expiresAt:b.expiresAt}:{})};
  const official={...(old||item),...update};const overlay={...item,...update};saved.set(id,official);
  if(same(official,overlay))delete remaining[id];else remaining[id]=overlay;
 }
 const next=[...saved.values()];if(!isDraftEntries(remaining)||next.some(i=>!isDraftEntries({[i.id]:i})))throw Error('Invalid resulting pantry');
 return {pantry:next,remaining,items:b.ids.map(id=>publicItem(saved.get(id)!))};
}


// Atomically add each newly purchased item with its own mandatory date and
// explicit destination. Unknown locations remain unchecked in the draft.
export function scopedIntake(pantry:PantryItem[],entries:DraftEntries,body:unknown){
 const b=body as {op?:string;revision?:number;householdRevision?:number;items?:Array<{name:unknown;amount:unknown;unit:unknown;expiresAt:unknown;location:unknown}>};
 if(!b||b.op!=='intake_save'||Object.keys(b).some(k=>!['op','revision','householdRevision','items'].includes(k))||!Array.isArray(b.items)||!b.items.length||b.items.length>12)throw Error('Provide 1–12 exact grocery items');
 const next=[...pantry],remaining={...entries},added:PantryItem[]=[];
 for(const x of b.items){
  if(!x||typeof x!=='object'||Object.keys(x).some(k=>!['name','amount','unit','expiresAt','location'].includes(k))||typeof x.name!=='string'||!x.name.trim()||x.name.length>120||typeof x.amount!=='number'||!Number.isFinite(x.amount)||x.amount<=0||x.amount>10000||typeof x.unit!=='string'||!x.unit.trim()||x.unit.length>60||typeof x.expiresAt!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(x.expiresAt)||isNaN(Date.parse(x.expiresAt))||new Date(x.expiresAt).toISOString().slice(0,10)!==x.expiresAt||(x.location!==null&&(typeof x.location!=='string'||!allowedLocations.includes(x.location))))throw Error('Each grocery requires a name, positive quantity, unit, calendar date and exact shelf or unassigned location');
  const item:PantryItem={id:'tello-'+randomUUID(),name:x.name.trim(),amount:x.amount,unit:x.unit.trim(),expiresAt:x.expiresAt,confirmed:x.location!==null,...(typeof x.location==='string'?{location:x.location}:{})};
  if(item.confirmed)next.push(item);else remaining[item.id]=item;added.push(item);
 }
 if(!isDraftEntries(remaining)||next.some(i=>!isDraftEntries({[i.id]:i})))throw Error('Invalid resulting pantry');
 return {pantry:next,remaining,items:added.map(publicItem)};
}

// Only a confirmed quantity correction of one current exact item can use
// this operation. Never commit other checked or edited rows as a side effect.
export function scopedQuantity(pantry:PantryItem[],entries:DraftEntries,body:unknown){
 const b=body as {op?:string;id?:string;beforeAmount?:number;amount?:number;unit?:string;revision?:number;householdRevision?:number}
 if(!b||b.op!=='quantity_save'||Object.keys(b).some(k=>!['op','id','beforeAmount','amount','unit','revision','householdRevision'].includes(k))||typeof b.id!=='string'||!b.id.length||b.id.length>120||typeof b.beforeAmount!=='number'||!Number.isFinite(b.beforeAmount)||b.beforeAmount<0||typeof b.amount!=='number'||!Number.isFinite(b.amount)||b.amount<=0||b.amount>10000||b.amount===b.beforeAmount||typeof b.unit!=='string'||!b.unit.trim()||b.unit.length>60)throw Error('Provide one exact item with its current and new quantity and unchanged unit')
 const item=applyDraft(pantry,entries).find(i=>i.id===b.id),old=pantry.find(i=>i.id===b.id)
 if(!item||item.amount!==b.beforeAmount||item.unit!==b.unit)throw Error('The exact item or its quantity changed; refresh and confirm again')
 if(old&&!same(old,item))throw Error('This item has conflicting manual edits; review them before correcting quantity')
 if(!old&&item.confirmed)throw Error('This checked item is not officially saved; review it before correcting quantity')
 const updated={...item,amount:b.amount},remaining={...entries}
 const next=old?pantry.map(i=>i.id===b.id?updated:i):pantry
 if(old)delete remaining[b.id];else remaining[b.id]=updated
 if(!isDraftEntries(remaining)||!isDraftEntries({[updated.id]:updated}))throw Error('Invalid resulting quantity')
 return {pantry:next,remaining,items:[publicItem(updated)]}
}


// All requested changes share one owner proof and both source revisions.
// Validate the entire list against the current state before any SQL write.
export function scopedBatch(pantry:PantryItem[],entries:DraftEntries,body:unknown){
 const b=body as {op?:string;revision?:number;householdRevision?:number;changes?:Array<{kind?:string;before?:ReturnType<typeof publicItem>;patch?:{amount?:number;expiresAt?:string;location?:string};item?:{name:unknown;amount:unknown;unit:unknown;expiresAt:unknown;location:unknown}}>};
 if(!b||b.op!=='batch_save'||!validRev(b.revision)||!validRev(b.householdRevision)||Object.keys(b).some(k=>!['op','revision','householdRevision','changes'].includes(k))||!Array.isArray(b.changes)||!b.changes.length||b.changes.length>12)throw Error('Provide one bounded list of exact grocery changes')
 const saved=new Map(pantry.map(i=>[i.id,i])),remaining={...entries},current=applyDraft(pantry,entries),seen=new Set<string>(),addNames=new Set<string>(),results:ReturnType<typeof publicItem>[]=[];
 const validDate=(d:unknown):d is string=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&!isNaN(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
 for(const c of b.changes){
  if(!c||typeof c!=='object'||Array.isArray(c))throw Error('Invalid batch step');
  if(c.kind==='add'){
   if(Object.keys(c).some(k=>!['kind','item'].includes(k))||!c.item)throw Error('Invalid addition');
   const norm=(x:unknown)=>typeof x==='string'?x.trim().toLowerCase().replace(/\s+/g,' '):'';
   const name=norm(c.item.name);if(!name||addNames.has(name)||current.some(i=>norm(i.name)===name))throw Error('An addition collides with an existing or duplicate item name');addNames.add(name);
   const result=scopedIntake([...saved.values()],remaining,{op:'intake_save',revision:b.revision,householdRevision:b.householdRevision,items:[c.item]});
   const item=result.items[0];if(!item||saved.has(item.id)||Object.hasOwn(remaining,item.id))throw Error('Addition not verified or duplicate ID');results.push(item);
   if(item.confirmed)saved.set(item.id,result.pantry.find(i=>i.id===item.id)!);else remaining[item.id]=result.remaining[item.id];
   continue;
  }
  if(c.kind!=='edit'||Object.keys(c).some(k=>!['kind','before','patch'].includes(k))||!c.before||!c.patch||typeof c.patch!=='object'||Array.isArray(c.patch)||!Object.keys(c.patch).length||Object.keys(c.patch).some(k=>!['amount','expiresAt','location'].includes(k)))throw Error('Unsupported batch step');
  const before=c.before,patch=c.patch,id=before.id;
  if(typeof id!=='string'||seen.has(id))throw Error('Each existing item must have one combined change');seen.add(id);
  const item=current.find(i=>i.id===id),old=saved.get(id);
  if(!item||!same(publicItem(item),before))throw Error('A listed grocery changed; review the entire list again');
  if(old&&!same(old,item)||!old&&item.confirmed||!old&&patch.location!==undefined&&(item.note!=null||item.fullness!=null))throw Error('A listed grocery has conflicting or unchecked manual edits; review first');
  if(patch.amount!==undefined&&(typeof patch.amount!=='number'||!Number.isFinite(patch.amount)||patch.amount<=0||patch.amount>10000||patch.amount===item.amount))throw Error('Invalid quantity change');
  if(patch.expiresAt!==undefined&&(!validDate(patch.expiresAt)||patch.expiresAt===item.expiresAt))throw Error('Invalid expiration change');
  if(patch.location!==undefined&&(typeof patch.location!=='string'||!allowedLocations.includes(patch.location)||patch.location===item.location&&item.confirmed||!validDate(patch.expiresAt||item.expiresAt)))throw Error('Invalid shelf or missing expiration date');
  const updated={...item,...patch,...(patch.location!==undefined?{confirmed:true}:{})};
  if(!isDraftEntries({[id]:updated}))throw Error('Invalid resulting grocery');
  if(old||updated.confirmed){saved.set(id,updated);delete remaining[id]}else remaining[id]=updated;
  results.push(publicItem(updated));
 }
 const next=[...saved.values()];
 if(!isDraftEntries(remaining)||next.some(i=>!isDraftEntries({[i.id]:i})))throw Error('Invalid resulting pantry');
 return {pantry:next,remaining,items:results};
}
