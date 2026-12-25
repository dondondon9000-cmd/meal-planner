// Independent, read-only projections of the persisted Hearth & Harvest model.
// No app writes, default seeding, AI/provider calls, credentials, member IDs,
// arbitrary JSON export, or unbounded records. Record text is untrusted data.
import { buildGroceryList, days, mealKinds, fullnessLevels, locationZones, pantryLocationsByZone, locationZoneOf, type PantryItem, type Recipe, type MealSlot, type GroceryItem } from '../../src/model.js'
import { applyDraft, isDraftEntries, allowedLocations } from '../../src/pantry-draft.js'
export const operations=['capabilities','meal_plan','shopping_list','recipe_details','pantry_details','household_settings','household_constraints','history','insights'] as const
export type Operation=typeof operations[number]
type Obj=Record<string,unknown>
export type ReadQuery={op:Operation;limit:number;offset:number;q:string;day?:number;kind?:string;store?:string;category?:string;checked?:boolean;favorite?:boolean;scope?:'saved'|'draft'|'waiting';location?:string;expiry?:'expired'|'today'|'soon'|'dated'|'undated';within?:number;fullness?:string;type?:string;from?:string;through?:string}
export type ReadInput={state?:Obj;revision?:number;updatedAt?:string|null;draft?:unknown;draftRevision?:number|null;history?:unknown[];historyTotal?:number}
const kindNames=Array.from(mealKinds)
const sources=['Hearth original','Family recipe','Sourced recipe','AI draft']
const stores=['Walmart','Farmers Market','Mercado']
const historyTypes=['meal_cooked','grocery_purchased','pantry_expired','pantry_used']
const maxPage:Record<Operation,number>={capabilities:1,meal_plan:21,shopping_list:100,recipe_details:5,pantry_details:100,household_settings:1,household_constraints:1,history:100,insights:1}
const extras:Record<Operation,string[]>={capabilities:[],meal_plan:['q','day','kind'],shopping_list:['q','store','category','checked'],recipe_details:['q','favorite'],pantry_details:['q','scope','location','expiry','within','fullness'],household_settings:[],household_constraints:[],history:['type','from','through'],insights:['from','through']}
export class BadReadQuery extends Error{}
export class ReadUnavailable extends Error{}
const isObj=(x:unknown): x is Obj=>!!x&&typeof x==='object'&&!Array.isArray(x)
const object=(x:unknown):Obj=>{if(!isObj(x))throw new ReadUnavailable('Saved source is missing or malformed');return x}
function array(x:unknown,name:string):unknown[]{if(!Array.isArray(x))throw new ReadUnavailable('Saved '+name+' is missing or malformed');if(x.length>10000)throw new ReadUnavailable('Saved '+name+' exceeds the safe read bound');return x}
const num=(x:unknown,lower=0,upper=1e9):x is number=>typeof x==='number'&&Number.isFinite(x)&&x>=lower&&x<=upper
const integer=(x:unknown,lower=0,upper=1e9):x is number=>num(x,lower,upper)&&Number.isSafeInteger(x)
const validDate=(x:unknown):x is string=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T12:00:00Z'))&&new Date(x+'T12:00:00Z').toISOString().slice(0,10)===x
const validTimestamp=(x:unknown):x is string=>typeof x==='string'&&x.length<=40&&Number.isFinite(Date.parse(x))
const lower=(x:string)=>x.trim().toLowerCase()
function text(x:unknown,max=240):string|null{return typeof x==='string'&&x.trim()&&x.length<=max?x.replace(/[\u0000-\u001f\u007f]/g,' ').trim():null}
function enumValue<T extends string>(x:unknown,values:readonly T[]):T|null{return typeof x==='string'&&values.includes(x as T)?x as T:null}
const optionalText=(x:unknown,max=240)=>x===undefined||x===null||x===''?null:text(x,max)
function validId(x:unknown):x is string{return typeof x==='string'&&x.length>0&&x.length<=180}
export function centralDate(at=new Date()):string{const p=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(at);return ['year','month','day'].map(k=>p.find(x=>x.type===k)!.value).join('-')}
function shiftDay(date:string,n:number){const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)}
const queryInt=(x:unknown,lo:number,hi:number,fallback?:number)=>{if(x===undefined&&fallback!==undefined)return fallback;if(typeof x!=='string'||!/^\d{1,7}$/.test(x)||!integer(Number(x),lo,hi))throw new BadReadQuery('Invalid read pagination or number');return Number(x)}
const queryText=(x:unknown,max=120)=>{if(x===undefined)return '';if(typeof x!=='string'||x.length>max||/[\u0000-\u001f\u007f]/.test(x))throw new BadReadQuery('Invalid search or filter');return x.trim()}
const queryEnum=<T extends string>(x:unknown,values:readonly T[]):T|undefined=>{if(x===undefined)return undefined;if(typeof x!=='string'||!values.includes(x as T))throw new BadReadQuery('Unsupported filter');return x as T}
export function parseReadQuery(raw:Obj):ReadQuery{
 const op=queryEnum(raw.op,operations);if(!op)throw new BadReadQuery('Choose an allowlisted read operation');
 if(Object.keys(raw).some(k=>!['op','limit','offset',...extras[op]].includes(k)))throw new BadReadQuery('Unexpected operation parameter');
 const q:ReadQuery={op,limit:queryInt(raw.limit,1,maxPage[op],maxPage[op]),offset:queryInt(raw.offset,0,1000000,0),q:queryText(raw.q)}
 if(op==='meal_plan'){if(raw.day!==undefined)q.day=queryInt(raw.day,0,6);q.kind=queryEnum(raw.kind,['Breakfast','Lunch','Dinner'])}
 if(op==='shopping_list'){q.store=queryEnum(raw.store,stores);q.category=queryText(raw.category,80)||undefined;const c=queryEnum(raw.checked,['true','false']);if(c!==undefined)q.checked=c==='true'}
 if(op==='recipe_details'){const f=queryEnum(raw.favorite,['true','false']);if(f!==undefined)q.favorite=f==='true'}
 if(op==='pantry_details'){
  q.scope=queryEnum(raw.scope,['saved','draft','waiting'])||'saved'
  q.location=queryEnum(raw.location,[...allowedLocations,...locationZones,'Unassigned','Freezer'])
  q.expiry=queryEnum(raw.expiry,['expired','today','soon','dated','undated']);if(raw.within!==undefined&&q.expiry!=='soon')throw new BadReadQuery('within only applies to soon expiration');q.within=queryInt(raw.within,1,365,30)
  q.fullness=queryEnum(raw.fullness,[...fullnessLevels,'unknown'])
 }
 if(op==='history'||op==='insights'){
  for(const key of ['from','through'] as const){if(raw[key]!==undefined){if(!validDate(raw[key]))throw new BadReadQuery('Use a valid YYYY-MM-DD date');q[key]=raw[key]}}
  if(q.from&&q.through&&q.from>q.through)throw new BadReadQuery('Date range is reversed')
  if(op==='history')q.type=queryEnum(raw.type,historyTypes)
 }
 if(['capabilities','household_settings','household_constraints','insights'].includes(op)&&q.offset!==0)throw new BadReadQuery('This operation has no pages')
 return q
}
const caps={
 meal_plan:'Saved weekday meal entries, servings, diner counts, leftovers; no independently dated future/past week versions.',
 shopping_list:'Computed exactly from saved meal slots, recipes, confirmed pantry, checked items, store overrides and manual items; no unsynced browser prices.',
 recipe_details:'Saved description, cuisine, prep/cook total minutes, cost tier, servings, ingredients, instructions, notes, ratings, favorites and cooking history metadata.',
 pantry_details:'Saved official pantry, persisted draft overlay or waiting items; amount, unit, confirmation, location, fullness, note, expiration.',
 household_settings:'Saved and effective cuisine, budget, cooking limit, week-start preference.',
 household_constraints:'Aggregate human/pet counts and saved food allergy/dislike notes without member names or IDs.',
 history:'Saved cooking/purchases and pantry used/expired events, date/type filters, typed event fields.',
 insights:'Saved history aggregates; recorded spending, event counts, store/category and week trends; bounded source with explicit partial coverage.',
}
export const unavailableFields={
 barcode:'Barcode scan looks up product name and brand, then saves only the parsed item. No barcode value is retained in the persisted PantryItem model.',
 nutrition:'No calories, macros, nutrition facts, or product-label ingredient panel is persisted. Recipe ingredient quantities are saved, but cannot establish nutrition or allergy safety.',
 local_only:'Unsynced browser drafts, temporary price-entry fields, scan/photo images, and inaccessible history are not persisted in the server record.',
 private_identifiers:'Account/session secrets and member names, individual identifiers and account IDs are not returned.',
}
type Context={invalid:number;reasons:Set<string>}
const context=():Context=>({invalid:0,reasons:new Set()})
function invalid(c:Context,why:string){c.invalid++;c.reasons.add(why)}
function limitedText(x:unknown,max:number,c:Context,label:string):string|null{
 if(x===undefined||x===null||x==='')return null
 if(typeof x!=='string'){c.reasons.add(label+' invalid');return null}
 if(x.length>max)c.reasons.add(label+' truncated')
 return x.slice(0,max).replace(/[\u0000-\u001f\u007f]/g,' ').trim()||null
}
function safeUrl(x:unknown,c:Context):string|null{
 if(x===undefined||x===null||x==='')return null
 const s=text(x,500)
 try{const url=new URL(s||'');if(url.protocol!=='https:'||url.username||url.password)throw Error();return url.origin+url.pathname}catch{c.reasons.add('invalid source URL omitted');return null}
}
function page(q:ReadQuery,items:unknown[],c:Context,extra:Obj={},sourceTotal?:number){
 const matched=sourceTotal??items.length,rows=sourceTotal===undefined?items.slice(q.offset,q.offset+q.limit):items
 const nextOffset=q.offset+rows.length<matched&&rows.length>0?q.offset+rows.length:null
 const paginated=q.offset>0||nextOffset!==null
 const complete=!paginated&&!c.invalid&&!c.reasons.size
 return {operation:q.op,rows,total:matched,totalMeaning:c.invalid?'valid matched records (invalid source rows omitted; true count uncertain)':'matched records in saved scope',returned:rows.length,offset:q.offset,limit:q.limit,nextOffset,
   verified:c.invalid===0&&c.reasons.size===0,coverage:{status:complete?'complete':'partial',complete,invalidRows:c.invalid,reasons:[...(paginated?['bounded page; additional or earlier matches not included']:[]),...c.reasons]},...extra}
}
function pantryRecords(v:unknown,c:Context):PantryItem[]{
 const result:PantryItem[]=[],ids=new Set<string>()
 for(const x of array(v,'pantry')){
  if(!isObj(x)||!validId(x.id)||ids.has(x.id)||!text(x.name,240)||!num(x.amount)||!text(x.unit,80)||typeof x.confirmed!=='boolean'){invalid(c,'invalid pantry rows omitted');continue}
  ids.add(x.id)
  const expiry=x.expiresAt===undefined||x.expiresAt===null||x.expiresAt===''?undefined:validDate(x.expiresAt)?x.expiresAt:null
  const fullness=x.fullness===undefined||x.fullness===null||x.fullness===''?undefined:enumValue(x.fullness,fullnessLevels)
  const loc=x.location===undefined||x.location===null||x.location===''?undefined:text(x.location,120)
  if(expiry===null||fullness===null||loc===null)c.reasons.add('invalid optional pantry field omitted')
  if(loc&&!allowedLocations.includes(loc))c.reasons.add('unrecognized saved location')
  result.push({id:x.id,name:text(x.name,240)!,amount:x.amount,unit:text(x.unit,80)!,confirmed:x.confirmed,expiresAt:expiry||undefined,fullness:fullness||undefined,location:loc||undefined,note:limitedText(x.note,1000,c,'pantry note')||undefined})
 }
 return result
}
function recipeRecords(v:unknown,c:Context):Recipe[]{
 const result:Recipe[]=[],ids=new Set<string>()
 for(const x of array(v,'recipes')){
  if(!isObj(x)||!validId(x.id)||ids.has(x.id)||!text(x.title,240)||!num(x.servings,0.001,10000)||!Array.isArray(x.ingredients)||!Array.isArray(x.instructions)){invalid(c,'invalid recipe rows omitted');continue}
  ids.add(x.id)
  const ingredients:Recipe['ingredients']=[]
  for(const i of x.ingredients){
   if(!isObj(i)||!text(i.name,240)||!num(i.amount)||!text(i.unit,80)||!text(i.category,100)){c.reasons.add('invalid ingredient rows omitted');continue}
   ingredients.push({name:text(i.name,240)!,unit:text(i.unit,80)!,category:text(i.category,100)!,amount:i.amount,store:optionalText(i.store,100)||undefined,linkedPantryItemId:validId(i.linkedPantryItemId)?i.linkedPantryItemId:undefined})
  }
  const instructions=x.instructions.flatMap(i=>{if(typeof i!=='string'){c.reasons.add('invalid instruction omitted');return []}return [i]})
  const cuisine=text(x.cuisine,120),cost=enumValue(x.cost,['$','$$','$$$']),sourceType=enumValue(x.sourceType,sources),minutes=num(x.minutes,0,100000)?x.minutes:null
  if(!cuisine||!cost||!sourceType||minutes===null)c.reasons.add('invalid or missing recipe metadata')
  result.push({id:x.id,title:text(x.title,240)!,servings:x.servings,ingredients,instructions,cuisine:cuisine||'',cost:(cost||'') as Recipe['cost'],sourceType:(sourceType||'') as Recipe['sourceType'],minutes:minutes??NaN,description:limitedText(x.description,1200,c,'recipe description')||'',source:optionalText(x.source,200)||undefined,sourceUrl:safeUrl(x.sourceUrl,c)||undefined,favorite:x.favorite===true,rating:num(x.rating,0,5)?x.rating:undefined,notes:limitedText(x.notes,1800,c,'recipe notes')||undefined,cookedCount:integer(x.cookedCount)?x.cookedCount:undefined,lastCookedAt:validTimestamp(x.lastCookedAt)?x.lastCookedAt:undefined,color:''})
 }
 return result
}
function slotRecords(v:unknown,recipes:Recipe[],c:Context):MealSlot[]{
 const result:MealSlot[]=[],keys=new Set<string>(),ids=new Set<string>()
 for(const x of array(v,'meal slots')){
  if(!isObj(x)||!validId(x.id)||ids.has(x.id)||!integer(x.day,0,6)||!enumValue(x.kind,kindNames)||!validId(x.recipeId)||!num(x.servings,0.001,10000)||!Array.isArray(x.diners)||x.diners.some(d=>!validId(d))||!recipes.some(r=>r.id===x.recipeId)){invalid(c,'invalid or dangling meal entries omitted');continue}
  ids.add(x.id);const key=x.day+'-'+x.kind
  if(keys.has(key)){invalid(c,'duplicate day/meal slot omitted');continue}keys.add(key)
  result.push({id:x.id,day:x.day,kind:x.kind as MealSlot['kind'],recipeId:x.recipeId,servings:x.servings,diners:x.diners as string[],leftoverFrom:validId(x.leftoverFrom)?x.leftoverFrom:undefined})
 }
 return result
}
function manualRecords(v:unknown,c:Context):GroceryItem[]{
 const result:GroceryItem[]=[]
 for(const x of array(v,'manual shopping items')){
  if(!isObj(x)||!validId(x.id)||!text(x.name,240)||!num(x.amount)||!text(x.unit,80)||!text(x.category,100)||typeof x.checked!=='boolean'||!enumValue(x.source,['manual','pet','plan'])){invalid(c,'invalid manual shopping rows omitted');continue}
  result.push({id:x.id,name:text(x.name,240)!,amount:x.amount,unit:text(x.unit,80)!,category:text(x.category,100)!,store:optionalText(x.store,100)||undefined,checked:x.checked,source:x.source as GroceryItem['source'],review:x.review===true})
 }
 return result
}
const search=(value:string,q:string)=>!q||lower(value).includes(lower(q))
export function projectState(q:ReadQuery,input:ReadInput,at=new Date()){
 if(q.op==='capabilities')return {operation:q.op,verified:true,coverage:{status:'complete',complete:true,invalidRows:0,reasons:[]},readOnly:true,operations:caps,unavailableFields}
 if(!integer(input.revision,1,Number.MAX_SAFE_INTEGER))throw new ReadUnavailable('Saved revision unavailable')
 const c=context(),state=object(input.state),base={source:'Saved Hearth & Harvest records',revision:input.revision,updatedAt:input.updatedAt&&validTimestamp(input.updatedAt)?input.updatedAt:null,asOf:at.toISOString(),readOnly:true}
 if(q.op==='pantry_details'){
  const saved=pantryRecords(state.pantry,c);let items=saved
  if(q.scope!=='saved'){
   if(!integer(input.draftRevision??0,0,Number.MAX_SAFE_INTEGER)||!isDraftEntries(input.draft))throw new ReadUnavailable('Persisted draft unavailable or invalid')
   items=applyDraft(saved,input.draft)
  }
  if(q.scope==='waiting')items=items.filter(i=>!i.confirmed)
  const today=centralDate(at)
  const matches=items.filter(i=>search(i.name,q.q)&&(!q.location||(q.location==='Unassigned'?!i.location:q.location==='Freezer'?!!i.location&&/^Deep Freezer/.test(i.location):q.location===i.location||locationZoneOf(i.location)===q.location))&&(!q.fullness||(q.fullness==='unknown'?!i.fullness:i.fullness===q.fullness))&&(!q.expiry||(q.expiry==='undated'?!i.expiresAt:q.expiry==='dated'?!!i.expiresAt:q.expiry==='expired'?!!i.expiresAt&&i.expiresAt<today:q.expiry==='today'?i.expiresAt===today:!!i.expiresAt&&i.expiresAt>=today&&i.expiresAt<=shiftDay(today,q.within||30))))
  const rows=matches.map(i=>({name:i.name,amount:i.amount,unit:i.unit,confirmed:i.confirmed,location:i.location||null,zone:locationZoneOf(i.location)||null,fullness:i.fullness||null,note:i.note||null,expiresAt:i.expiresAt||null}))
  return page(q,rows,c,{...base,scope:q.scope||'saved',draftRevision:q.scope==='saved'?null:input.draftRevision??0,today,timeZone:'America/Chicago',summary:{confirmed:matches.filter(i=>i.confirmed).length,unconfirmed:matches.filter(i=>!i.confirmed).length,missingExpiration:matches.filter(i=>!i.expiresAt).length,expired:matches.filter(i=>i.expiresAt&&i.expiresAt<today).length},unavailableFields:{barcode:unavailableFields.barcode,nutrition:unavailableFields.nutrition}})
 }
 if(q.op==='meal_plan'){
  const recipes=recipeRecords(state.recipes,c),slots=slotRecords(state.slots,recipes,c)
  const rows=slots.filter(s=>(q.day===undefined||s.day===q.day)&&(!q.kind||q.kind===s.kind)&&search(recipes.find(r=>r.id===s.recipeId)!.title,q.q)).sort((a,b)=>a.day-b.day||kindNames.indexOf(a.kind)-kindNames.indexOf(b.kind)).map(s=>({day:s.day,weekday:days[s.day],kind:s.kind,title:recipes.find(r=>r.id===s.recipeId)!.title,servings:s.servings,diners:s.diners.length,leftover:!!s.leftoverFrom}))
  return page(q,rows,c,{...base,scope:'Current saved day-of-week plan (Monday=0); no dated historical or future plan version.'})
 }
 if(q.op==='recipe_details'){
  const recipes=recipeRecords(state.recipes,c).filter(r=>search(r.title,q.q)&&(q.favorite===undefined||q.favorite===!!r.favorite))
  // Detail caps are explicit; do not imply a truncated recipe is complete.
  const rows=recipes.map(r=>{
   if(r.ingredients.length>80||r.instructions.length>40)c.reasons.add('recipe detail exceeds safe field bound')
   return {title:r.title,description:r.description||null,cuisine:r.cuisine||null,minutes:Number.isFinite(r.minutes)?r.minutes:null,cost:r.cost||null,servings:r.servings,sourceType:r.sourceType||null,source:r.source||null,sourceUrl:r.sourceUrl||null,favorite:!!r.favorite,rating:r.rating??null,notes:r.notes||null,cookedCount:r.cookedCount??null,lastCookedAt:r.lastCookedAt||null,ingredientsCount:r.ingredients.length,instructionCount:r.instructions.length,ingredients:r.ingredients.slice(0,80).map(i=>({name:i.name,amount:i.amount,unit:i.unit,category:i.category,store:i.store||null,linkedToPantry:!!i.linkedPantryItemId})),instructions:r.instructions.slice(0,40).map(i=>limitedText(i,800,c,'recipe instruction')||''),nutrition:null}
  })
  return page(q,rows,c,{...base,unavailableFields:{nutrition:unavailableFields.nutrition}})
 }
 if(q.op==='shopping_list'){
  const recipes=recipeRecords(state.recipes,c),slots=slotRecords(state.slots,recipes,c),pantry=pantryRecords(state.pantry,c),manual=manualRecords(state.manualItems,c),checks=object(state.groceryChecks),overrides=object(state.storeOverrides)
  const planned=buildGroceryList(slots,recipes,pantry).map(i=>({...i,checked:checks[i.id]===true,store:optionalText(overrides[i.name],100)||i.store||'Walmart'}))
  if(Object.values(checks).some(x=>typeof x!=='boolean')||Object.values(overrides).some(x=>typeof x!=='string'))c.reasons.add('invalid check or store preference')
  const all=[...planned,...manual].map(i=>({...i,store:i.store||'Walmart'}))
  if(all.some(i=>!stores.includes(i.store)))c.reasons.add('unknown saved store; item may not display in a current shopping column')
  const rows=all.filter(i=>search(i.name,q.q)&&(!q.store||q.store===i.store)&&(!q.category||lower(q.category)===lower(i.category))&&(q.checked===undefined||q.checked===i.checked))
   .map(i=>({name:i.name,amount:i.amount,unit:i.unit,category:i.category,store:i.store,source:i.source,checked:i.checked,review:i.review??false}))
  return page(q,rows,c,{...base,scope:'Same saved-plan shopping calculation as the app; confirmed pantry deductions and leftovers, check states, store preferences, manual items.',summary:{matchingChecked:rows.filter(i=>i.checked).length,matchingRemaining:rows.filter(i=>!i.checked).length,plannedCount:planned.length,manualCount:manual.length},notice:'Entered but unrecorded browser prices and unsynced changes are not available.'})
 }
 if(q.op==='household_settings'){
  const p=object(state.preferences),settings:Obj={},defaults:Obj={cuisine:'Flexible',cookingLimit:45,budget:'Balanced',weekBegins:'Monday'}
  for(const key of ['cuisine','cookingLimit','budget','weekBegins']){
   const value=p[key],valueOk=key==='cuisine'?enumValue(value,['Flexible','Mediterranean','Mexican-inspired','Comfort food']):key==='budget'?enumValue(value,['Frugal','Balanced','Flexible']):key==='weekBegins'?enumValue(value,['Monday','Sunday']):[30,45,60].includes(value as number)?value:null
   if(value!==undefined&&value!==null&&value!==''&&valueOk===null)c.reasons.add('unknown saved '+key+' omitted')
   settings[key]={saved:valueOk??null,effective:valueOk??defaults[key],usesDefault:valueOk===null}
  }
  return page(q,[settings],c,base)
 }
 if(q.op==='household_constraints'){
  const members=array(state.members,'household members'),allergies=new Set<string>(),dislikes=new Set<string>();let humans=0,pets=0
  for(const m of members){
   if(!isObj(m)||!enumValue(m.kind,['human','dog'])){invalid(c,'invalid member records omitted');continue}
   if(m.kind==='dog'){pets++;continue}humans++
   const allergy=limitedText(m.allergies,240,c,'food allergy note'),dislike=limitedText(m.dislikes,240,c,'food dislike note');if(allergy)allergies.add(allergy);if(dislike)dislikes.add(dislike)
  }
  if(allergies.size>50||dislikes.size>50)c.reasons.add('aggregate food notes truncated')
  return page(q,[{humanCount:humans,petCount:pets,allergyNotes:[...allergies].slice(0,50),dislikeNotes:[...dislikes].slice(0,50)}],c,{...base,notice:'Saved food notes only; no links to individual household members. Verify actual ingredient labels and medical needs.'})
 }
 throw new BadReadQuery('Unsupported state operation')
}
function eventRows(input:ReadInput,c:Context){
 if(!integer(input.historyTotal,0,Number.MAX_SAFE_INTEGER))throw new ReadUnavailable('History count unavailable')
 const data=array(input.history,'history page');const out:Obj[]=[]
 for(const x of data){
  if(!isObj(x)||!enumValue(x.type,historyTypes)||!validTimestamp(x.occurredAt)||!isObj(x.payload)){invalid(c,'invalid event records omitted');continue}
  const p=x.payload,common={type:x.type,occurredAt:new Date(x.occurredAt).toISOString()}
  if(x.type==='meal_cooked'){
   const title=text(p.title,240)
   if(!title){invalid(c,'meal history missing title');continue}
   out.push({...common,title,cuisine:optionalText(p.cuisine,120),minutes:num(p.minutes)?p.minutes:null,cost:enumValue(p.cost,['$','$$','$$$']),servings:num(p.servings)?p.servings:null,diners:integer(p.diners)?p.diners:null,leftover:typeof p.leftover==='boolean'?p.leftover:null})
  }else{
   const name=text(p.name,240)
   if(!name){invalid(c,'grocery history missing name');continue}
   const item={...common,name,category:optionalText(p.category,100),amount:num(p.amount)?p.amount:null,unit:optionalText(p.unit,80)}
   if(x.type==='grocery_purchased')out.push({...item,store:optionalText(p.store,100),source:enumValue(p.source,['plan','manual','pet']),price:num(p.price,0,1e7)?p.price:null})
   else out.push({...item,location:optionalText(p.location,120),zone:optionalText(p.zone,120)})
  }
 }
 return out
}
function localWeek(iso:string){const day=centralDate(new Date(iso)),dow=new Date(day+'T12:00:00Z').getUTCDay();return shiftDay(day,-((dow+6)%7))}
function ranked(map:Map<string,number>){return [...map].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,50).map(([name,total])=>({name,total}))}
export function projectHistory(q:ReadQuery,input:ReadInput,at=new Date()){
 const c=context(),rows=eventRows(input,c),total=input.historyTotal!
 const actualRead=input.history!.length
 if(actualRead>total)throw new ReadUnavailable('History page count mismatch')
 if(q.op==='history'){
  if(actualRead!==Math.min(Math.max(0,total-q.offset),q.limit))throw new ReadUnavailable('History page incomplete')
  const result=page(q,rows,c,{source:'Saved Hearth & Harvest history',asOf:at.toISOString(),readOnly:true,timeZone:'America/Chicago',from:q.from||null,through:q.through||null,type:q.type||null},total)
  // Pagination advances by source page, not the number of sanitized rows.
  result.nextOffset=q.offset+actualRead<total&&actualRead>0?q.offset+actualRead:null
  return result
 }
 if(q.op==='insights'){
  if(actualRead!==Math.min(total,5000))throw new ReadUnavailable('History aggregate bounded read incomplete')
  if(actualRead<total)c.reasons.add('insights derived from newest 5000 matching history events only')
  const purchases=rows.filter(r=>r.type==='grocery_purchased'),cooked=rows.filter(r=>r.type==='meal_cooked'),used=rows.filter(r=>r.type==='pantry_used'),expired=rows.filter(r=>r.type==='pantry_expired')
  const spendStore=new Map<string,number>(),spendCategory=new Map<string,number>(),spendWeek=new Map<string,number>(),cookWeek=new Map<string,number>(),cookRecipe=new Map<string,number>(),wasteCategory=new Map<string,number>()
  const add=(m:Map<string,number>,k:unknown,n:number)=>{const key=typeof k==='string'&&k?k:'Unspecified';m.set(key,(m.get(key)||0)+n)}
  let cents=0,priced=0
  for(const r of purchases)if(num(r.price,0,1e7)){const p=Math.round(r.price*100);cents+=p;priced++;add(spendStore,r.store,p);add(spendCategory,r.category,p);add(spendWeek,localWeek(r.occurredAt as string),p)}
  for(const r of cooked){add(cookWeek,localWeek(r.occurredAt as string),1);add(cookRecipe,r.title,1)}
  for(const r of expired)add(wasteCategory,r.category,1)
  for(const m of [spendStore,spendCategory,spendWeek,cookWeek,cookRecipe,wasteCategory])if(m.size>50)c.reasons.add('aggregate groups truncated to 50')
  if(priced<purchases.length)c.reasons.add('some recorded purchases have no recorded price')
  const unknownCooked=cooked.filter(r=>r.leftover===null).length
  if(unknownCooked)c.reasons.add('some cooking events do not record whether leftovers were used')
  const dollar=(r:ReturnType<typeof ranked>)=>r.map(x=>({name:x.name,total:x.total/100}))
  return page(q,[{eventsInSource:total,eventsEvaluated:rows.length,purchases:purchases.length,pricedPurchases:priced,unpricedPurchases:purchases.length-priced,recordedSpendUSD:priced?cents/100:null,cookedMeals:cooked.length,leftovers:cooked.filter(r=>r.leftover===true).length,freshCooked:cooked.filter(r=>r.leftover===false).length,pantryUsed:used.length,pantryExpired:expired.length,wasteRate:used.length+expired.length?Math.round(expired.length/(used.length+expired.length)*100):null,spendByStore:dollar(ranked(spendStore)),spendByCategory:dollar(ranked(spendCategory)),spendByWeek:dollar(ranked(spendWeek)),cookByWeek:ranked(cookWeek),cookedRecipesInHistory:ranked(cookRecipe),wasteByCategory:ranked(wasteCategory)}],c,{source:'Recorded Hearth & Harvest history only',asOf:at.toISOString(),timeZone:'America/Chicago',from:q.from||null,through:q.through||null,readOnly:true,notice:'Only saved events and recorded prices; this does not establish all household spending or pantry waste.'})
 }
 throw new BadReadQuery('Unsupported history operation')
}
