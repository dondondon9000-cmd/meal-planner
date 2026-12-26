import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { buildGroceryList, type GroceryItem, type MealSlot, type Recipe, type PantryItem } from '../../src/model.js'

type Row = Record<string, unknown>
export type State = { manualItems?: unknown; recipes?: unknown; slots?: unknown; pantry?: unknown; preferences?: unknown; groceryChecks?: unknown; storeOverrides?: unknown }
export type Snapshot = { revision: number; state: State }
type Change = { field: string; before: unknown; after: unknown }
const record = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x)
const keys = (x: Row, allowed: string[]) => { if (Object.keys(x).sort().join(',') !== allowed.sort().join(',')) throw Error('Unexpected or missing action fields') }
const string = (x: unknown, max=120): string => { if(typeof x!=='string'||!x.trim()||x.length>max||x!==x.trim())throw Error('Invalid exact text');return x }
const number = (x: unknown, min:number, max:number, integer=false):number => {if(typeof x!=='number'||!Number.isFinite(x)||x<min||x>max||(integer&&!Number.isInteger(x)))throw Error('Invalid number');return x}
const choices = (x:unknown, values:unknown[])=>{if(!values.includes(x))throw Error('Unsupported value');return x}
const stores=['Walmart','Farmers Market','Mercado']
const settings:Record<string,unknown[]>={cuisine:['Flexible','Mediterranean','Mexican-inspired','Comfort food'],cookingLimit:[30,45,60],budget:['Frugal','Balanced','Flexible'],weekBegins:['Monday','Sunday']}
export const controlOps=['shopping_add','shopping_remove','shopping_store','recipe_favorite','recipe_rating','meal_remove','meal_move','household_preference']
const stateFields=['manualItems','recipes','slots','pantry','preferences','groceryChecks','storeOverrides']
export const same = (a:unknown,b:unknown):boolean => canonical(a)===canonical(b)
function canonical(x:unknown):string {if(Array.isArray(x))return '['+x.map(canonical).join(',')+']'; if(record(x))return '{'+Object.keys(x).filter(k=>x[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';return JSON.stringify(x)??'null'}
function rows(x:unknown):Row[]{if(!Array.isArray(x)||x.some(i=>!record(i)||typeof i.id!=='string')||new Set(x.map(i=>i.id)).size!==x.length)throw Error('Saved records unavailable');return x}
function exact(list:Row[],id:unknown):Row {const key=string(id);const result=list.find(r=>r.id===key);if(!result)throw Error('Exact saved record unavailable');return result}
function target(list:Row[],action:Row,kind:'shopping'|'recipe'|'meal',extra:string[]):Row {
 if(Object.hasOwn(action,'id')){keys(action,['op','id',...extra]);return exact(list,action.id)}
 if(kind==='shopping'){
  const selectorKeys=['name',...(Object.hasOwn(action,'sourceStore')?['sourceStore']:[]),...(Object.hasOwn(action,'unit')?['unit']:[])]
  keys(action,['op',...selectorKeys,...extra])
  const name=string(action.name,240).toLowerCase(),store=action.sourceStore===undefined?undefined:choices(action.sourceStore,stores),unit=action.unit===undefined?undefined:string(action.unit,60).toLowerCase()
  const matches=list.filter(r=>typeof r.name==='string'&&r.name.toLowerCase()===name&&(store===undefined||(r.store||'Walmart')===store)&&(unit===undefined||typeof r.unit==='string'&&r.unit.toLowerCase()===unit))
  if(matches.length!==1)throw Error('Shopping item missing or ambiguous; provide exact name, source store or unit')
  return matches[0]
 }
 if(kind==='recipe'){
  keys(action,['op','title',...extra]);const name=string(action.title,240).toLowerCase()
  const matches=list.filter(r=>typeof r.title==='string'&&r.title.toLowerCase()===name)
  if(matches.length!==1)throw Error('Recipe missing or ambiguous; provide exact saved ID')
  return matches[0]
 }
 keys(action,['op','sourceDay','kind',...extra]);const day=number(action.sourceDay,0,6,true),meal=choices(action.kind,['Breakfast','Lunch','Dinner'])
 const matches=list.filter(r=>r.day===day&&r.kind===meal)
 if(matches.length!==1)throw Error('Meal slot missing or ambiguous; provide exact ID')
 return matches[0]
}
function assertSnapshot(s:Snapshot){if(!s||!Number.isSafeInteger(s.revision)||s.revision<1||!record(s.state))throw Error('Saved household unavailable')}
function plannedShopping(s:State):GroceryItem[]{
 const r=rows(s.recipes),p=rows(s.pantry),m=rows(s.slots)
 if(!record(s.groceryChecks)||!record(s.storeOverrides))throw Error('Shopping source unavailable')
 const checks=s.groceryChecks, overrides=s.storeOverrides; return buildGroceryList(m as unknown as MealSlot[],r as unknown as Recipe[],p as unknown as PantryItem[]).map(i=>({...i,checked:checks[i.id]===true,store:(typeof overrides[i.name]==='string'?String(overrides[i.name]):'')||i.store||'Walmart'}))
}
export function planControl(s:Snapshot, action:unknown, newId:string):{changes:Change[];updates:State}{
 assertSnapshot(s);if(!record(action)||!controlOps.includes(String(action.op)))throw Error('Unsupported household control')
 const op=action.op, changes:Change[]=[],updates:State={}
 function replace(field:keyof State, list:Row[], before:Row|null, after:Row|null){
  changes.push({field,before,after})
  updates[field]=before?list.flatMap(row=>row.id===before.id?(after?[after]:[]):[row]):[...list,after]
 }
 if(op==='shopping_add'){
  keys(action,['op','name','amount','unit','store'])
  const list=rows(s.state.manualItems), id=string(newId)
  if(list.some(r=>r.id===id))throw Error('New shopping ID already exists')
  const after={id,name:string(action.name,240),amount:number(action.amount,0.000001,10000),unit:string(action.unit,60),category:'Other',store:choices(action.store,stores),checked:false,source:'manual'}
  if(list.some(r=>r.source==='manual'&&String(r.name).toLowerCase()===after.name.toLowerCase()&&r.unit===after.unit&&r.store===after.store))throw Error('Matching manual shopping item already exists; review existing row')
  replace('manualItems',list,null,after)
 }else if(op==='shopping_remove'||op==='shopping_store'){
  const list=rows(s.state.manualItems),before=target(list,action,'shopping',op==='shopping_remove'?[]:['store'])
  if(!['manual','pet'].includes(String(before.source)))throw Error('Only an existing manual or pet shopping row may be changed')
  replace('manualItems',list,before,op==='shopping_remove'?null:{...before,store:choices(action.store,stores)})
 }else if(op==='recipe_favorite'||op==='recipe_rating'){
  const list=rows(s.state.recipes),before=target(list,action,'recipe',['value'])
  const field=op==='recipe_favorite'?'favorite':'rating'
  const value=op==='recipe_favorite'?choices(action.value,[true,false]):number(action.value,1,5,true)
  changes.push({field:'recipe '+field,before:{id:before.id,title:before.title,value:before[field]??null},after:{id:before.id,title:before.title,value}})
  updates.recipes=list.map(r=>r.id===before.id?{...r,[field]:value}:r)
 }else if(op==='meal_remove'||op==='meal_move'){
  const list=rows(s.state.slots),before=target(list,action,'meal',op==='meal_remove'?[]:['day']),recipe=exact(rows(s.state.recipes),before.recipeId)
  const day=op==='meal_move'?number(action.day,0,6,true):null
  if(day!==null&&list.some(r=>r.id!==before.id&&r.day===day&&r.kind===before.kind))throw Error('Destination already has a meal; no replacement made')
  if(list.some(r=>r.leftoverFrom===before.id))throw Error('Meal has a dependent leftover; review directly in app')
  const after=day===null?null:{...before,day}
  replace('slots',list,before,after);changes[0]={field:'meal plan',before:{...before,title:recipe.title},after:after?{...after,title:recipe.title}:null}
  const oldShopping=plannedShopping(s.state),newShopping=plannedShopping({...s.state,...updates})
  const oldMap=new Map(oldShopping.map(x=>[x.id,x])),newMap=new Map(newShopping.map(x=>[x.id,x]))
  for(const id of new Set([...oldMap.keys(),...newMap.keys()])){const a=oldMap.get(id)??null,b=newMap.get(id)??null;if(!same(a,b))changes.push({field:'generated shopping row',before:a,after:b})}
 }else{
  keys(action,['op','field','value']);const field=string(action.field)
  if(!Object.hasOwn(settings,field)||!record(s.state.preferences))throw Error('Unsupported household preference')
  const value=choices(action.value,settings[field]);changes.push({field:'preference '+field,before:s.state.preferences[field]??null,after:value})
  updates.preferences={...s.state.preferences,[field]:value}
 }
 if(changes.length>50||Buffer.byteLength(JSON.stringify(changes))>40000)throw Error('Too many changes; review directly in app')
 if(changes.every(c=>same(c.before,c.after)))throw Error('Already in requested state; nothing to change')
 if(Object.keys(updates).some(k=>!stateFields.includes(k)))throw Error('Unsupported state update')
 return {changes,updates}
}
type Proof={revision:number;action:unknown;id:string;expires:number;changes:Change[]}
function sign(x:string,key:string){return createHmac('sha256',key).update('tello-household-control:v1:'+x).digest('hex')}
export function previewControl(s:Snapshot,action:unknown,key:string,now=Date.now()){
 const id='tello-'+randomUUID(),plan=planControl(s,action,id),expires=now+10*60_000
 const proof:Proof={revision:s.revision,action,id,expires,changes:plan.changes},payload=Buffer.from(JSON.stringify(proof)).toString('base64url')
 return {phase:'preview',verified:false,revision:s.revision,changes:plan.changes,approval:payload+'.'+sign(payload,key),expiresAt:new Date(expires).toISOString()}
}
export function commitControl(s:Snapshot,action:unknown,approval:unknown,key:string,now=Date.now()){
 if(typeof approval!=='string'||approval.length>100000)throw Error('Exact preview approval required')
 const [payload,hash,...extra]=approval.split('.')
 if(extra.length||!/^[a-f0-9]{64}$/.test(hash||'')||!timingSafeEqual(Buffer.from(hash),Buffer.from(sign(payload,key))))throw Error('Invalid preview approval')
 const proof=JSON.parse(Buffer.from(payload,'base64url').toString()) as Proof
 if(proof.expires<now||proof.revision!==s.revision||!same(proof.action,action))throw Error('Preview expired or saved records changed; review again')
 const plan=planControl(s,action,proof.id)
 if(!same(proof.changes,plan.changes))throw Error('Preview no longer matches proposed changes')
 return plan
}
