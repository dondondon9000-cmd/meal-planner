import { test,expect } from 'vitest'
import type {VercelRequest,VercelResponse} from '@vercel/node'
import { buildGroceryList } from '../../src/model.js'
import {parseReadQuery,projectState,projectHistory,centralDate,ReadUnavailable} from './tello-expanded-read.js'
import {createExpandedReadHandler} from '../tello-expanded-read.js'
const at=new Date('2027-01-02T02:00:00Z')
const ingredient=(name:string,amount:number,unit:string,category='Produce')=>({name,amount,unit,category,store:'Walmart'})
const recipe=(id:string,title:string)=>({id,title,description:'Fixture meal',cuisine:'American',minutes:25,cost:'$',servings:2,ingredients:[ingredient('apple',4,'each'),ingredient('milk',2,'cup','Dairy')],instructions:['Wash and prepare','Cook safely'],sourceType:'Family recipe',sourceUrl:'https://example.invalid/recipe?session=not-returned',favorite:true,rating:4,notes:'Use a serving spoon',cookedCount:3,lastCookedAt:'2026-12-20T00:00:00Z',color:'#123'})
const state={
 recipes:[recipe('r1','Apple Breakfast'),recipe('r2','Apple Dinner')],
 slots:[{id:'s1',day:0,kind:'Breakfast',recipeId:'r1',diners:['private-a','private-b','private-c','private-d'],servings:4},{id:'s2',day:1,kind:'Lunch',recipeId:'r1',diners:['private-a'],servings:1,leftoverFrom:'s1'}],
 pantry:[{id:'p1',name:'apple',amount:3,unit:'each',confirmed:true,location:'Pantry Shelf 1',expiresAt:'2026-12-31',fullness:'half',note:'For holiday pie'},{id:'p2',name:'milk',amount:1,unit:'cup',confirmed:true,location:'Fridge Shelf 2',expiresAt:'2027-01-04'},{id:'p3',name:'Beans',amount:2,unit:'can',confirmed:true}],
 manualItems:[{id:'m1',name:'Dish soap',amount:1,unit:'bottle',category:'Household',store:'Mercado',checked:false,source:'manual'}],
 groceryChecks:{'plan-apple-each':true},storeOverrides:{milk:'Farmers Market'},
 preferences:{cuisine:'Mediterranean',cookingLimit:30,budget:'Frugal',weekBegins:'Sunday',token:'SECRET-NOT-RETURNED'},
 members:[{id:'private-a',name:'Private name A',kind:'human',allergies:'Soy',dislikes:'Mushrooms'},{id:'private-b',name:'Private name B',kind:'human',allergies:'Soy'},{id:'private-pet',name:'Private Pet',kind:'dog'}],
 accountSecret:'SECRET-NOT-RETURNED'
}
const input={state,revision:10,updatedAt:'2026-12-31T00:00:00Z',draftRevision:3,draft:{p1:null,d1:{id:'d1',name:'pending eggs',amount:12,unit:'each',confirmed:false}}}
const query=(op:string,extra:Record<string,unknown>={})=>parseReadQuery({op,...extra})
const invoke=(op:string,extra:Record<string,unknown>={})=>projectState(query(op,extra),input,at)
test('strict query allowlist rejects write operations, data export, oversized pages, unexpected filter, invalid dates',()=>{
 for(const q of [{op:'save_recipe'},{op:'shopping_list',admin:'true'},{op:['shopping_list']},{op:'pantry_details',scope:'all'},{op:'recipe_details',limit:'6'},{op:'history',through:'2027-02-29'},{op:'history',from:'2027-02-01',through:'2027-01-01'},{op:'pantry_details',expiry:'soon',within:'366'},{op:'pantry_details',expiry:'expired',within:'3'},{op:'meal_plan',day:'7'}])expect(()=>parseReadQuery(q)).toThrow()
 expect(query('shopping_list',{checked:'false'}).checked).toBe(false)
 expect(query('meal_plan',{day:'0'}).day).toBe(0)
})
test('current meal plan returns sorted saved slots and servings, never member names or raw IDs',()=>{
 const r=invoke('meal_plan')
 expect(r.rows).toEqual([{day:0,weekday:'Mon',kind:'Breakfast',title:'Apple Breakfast',servings:4,diners:4,leftover:false},{day:1,weekday:'Tue',kind:'Lunch',title:'Apple Breakfast',servings:1,diners:1,leftover:true}])
 expect(JSON.stringify(r)).not.toMatch(/private-|SECRET-NOT-RETURNED/)
 expect(r.coverage.complete).toBe(true)
 expect(invoke('meal_plan',{day:'1',kind:'Lunch'}).total).toBe(1)
 expect(invoke('meal_plan',{day:'1',kind:'Breakfast'}).total).toBe(0)
})
test('shopping list matches native app calculation including pantry deductions, scaled serving, leftover exclusions, store and checked',()=>{
 const expected=buildGroceryList(state.slots,state.recipes as never,state.pantry as never)
 expect(expected.find(i=>i.name==='apple')?.amount).toBe(5)
 const r=invoke('shopping_list')
 expect(r.rows).toEqual([
  {name:'apple',amount:5,unit:'each',category:'Produce',store:'Walmart',source:'plan',checked:true,review:false},
  {name:'milk',amount:3,unit:'cup',category:'Dairy',store:'Farmers Market',source:'plan',checked:false,review:false},
  {name:'Dish soap',amount:1,unit:'bottle',category:'Household',store:'Mercado',source:'manual',checked:false,review:false}
 ])
 expect(r.summary).toEqual({matchingChecked:1,matchingRemaining:2,plannedCount:2,manualCount:1})
 const pending=invoke('shopping_list',{checked:'false',store:'Farmers Market'})
 expect(pending.total).toBe(1)
 expect(pending.rows[0]).toMatchObject({name:'milk',amount:3})
})
test('recipe details include quantities and instructions, favorites and notes, explicitly no nutritional values; pages have correct count and coverage',()=>{
 const r=invoke('recipe_details',{q:'apple',favorite:'true',limit:'1'})
 expect(r.total).toBe(2);expect(r.nextOffset).toBe(1);expect(r.coverage.complete).toBe(false);expect(r.verified).toBe(true)
 expect(r.rows[0]).toMatchObject({title:'Apple Breakfast',servings:2,minutes:25,notes:'Use a serving spoon',rating:4,cookedCount:3,nutrition:null,ingredients:[{name:'apple',amount:4,unit:'each'},{name:'milk',amount:2,unit:'cup'}],instructions:['Wash and prepare','Cook safely']})
 expect(JSON.stringify(r)).not.toContain('session=not-returned')
 expect(invoke('recipe_details',{q:'does not exist'}).total).toBe(0)
 const second=invoke('recipe_details',{q:'apple',limit:'1',offset:'1'});expect(second.rows[0]).toMatchObject({title:'Apple Dinner'});expect(second.nextOffset).toBeNull()
})
test('pantry saved, draft, waiting remain separate; fullness, notes, storage zone and expiry use Central dates',()=>{
 expect(centralDate(at)).toBe('2027-01-01')
 const saved=invoke('pantry_details');expect(saved.total).toBe(3);expect(saved.summary).toEqual({confirmed:3,unconfirmed:0,missingExpiration:1,expired:1})
 const expired=invoke('pantry_details',{expiry:'expired',location:'Pantry',fullness:'half'});expect(expired.rows).toEqual([{name:'apple',amount:3,unit:'each',confirmed:true,location:'Pantry Shelf 1',zone:'Pantry',fullness:'half',note:'For holiday pie',expiresAt:'2026-12-31'}])
 expect(invoke('pantry_details',{scope:'draft'}).rows).not.toEqual(saved.rows)
 expect(invoke('pantry_details',{scope:'waiting'}).rows).toEqual([expect.objectContaining({name:'pending eggs',confirmed:false})])
 expect(invoke('pantry_details',{expiry:'soon',within:'3'}).rows).toEqual([expect.objectContaining({name:'milk',expiresAt:'2027-01-04'})])
 expect(invoke('pantry_details',{expiry:'undated',location:'Unassigned'}).rows).toEqual([expect.objectContaining({name:'Beans'})])
 expect(invoke('pantry_details',{scope:'saved',q:'pending'}).total).toBe(0)
 expect(()=>projectState(query('pantry_details',{scope:'draft'}),{state,revision:10},at)).toThrow(ReadUnavailable)
})
test('household settings/food constraints are typed allowlisted and omit name/id/account data',()=>{
 const s=invoke('household_settings')
 expect(s.rows).toEqual([{cuisine:{saved:'Mediterranean',effective:'Mediterranean',usesDefault:false},cookingLimit:{saved:30,effective:30,usesDefault:false},budget:{saved:'Frugal',effective:'Frugal',usesDefault:false},weekBegins:{saved:'Sunday',effective:'Sunday',usesDefault:false}}])
 const c=invoke('household_constraints')
 expect(c.rows).toEqual([{humanCount:2,petCount:1,allergyNotes:['Soy'],dislikeNotes:['Mushrooms']}])
 expect(JSON.stringify([s,c])).not.toMatch(/private-a|Private name|Private Pet|SECRET-NOT-RETURNED/)
 const defaults=projectState(query('household_settings'),{state:{preferences:{}},revision:1},at)
 expect(defaults.rows[0]).toMatchObject({cuisine:{saved:null,effective:'Flexible',usesDefault:true}})
})
test('malformed saved source cannot masquerade as complete empty data',()=>{
 expect(()=>projectState(query('shopping_list'),{state:{recipes:[]},revision:8},at)).toThrow(ReadUnavailable)
 expect(()=>projectState(query('meal_plan'),{state,revision:0},at)).toThrow(ReadUnavailable)
 const broken={...input,state:{...state,pantry:[...state.pantry,{name:'invalid row',email:'secret@example.invalid'}]}}
 const result=projectState(query('pantry_details'),broken,at)
 expect(result.total).toBe(3);expect(result.verified).toBe(false);expect(result.coverage.invalidRows).toBe(1);expect(result.coverage.status).toBe('partial');expect(JSON.stringify(result)).not.toContain('secret@example')
})
const history=[
 {type:'grocery_purchased',occurredAt:'2027-01-02T03:00:00Z',payload:{name:'apple',amount:2,unit:'each',category:'Produce',store:'Walmart',source:'plan',price:3.52,account:'hidden'}},
 {type:'grocery_purchased',occurredAt:'2027-01-01T03:00:00Z',payload:{name:'milk',amount:1,unit:'cup',category:'Dairy',store:'Walmart',source:'plan',price:null}},
 {type:'meal_cooked',occurredAt:'2027-01-01T01:00:00Z',payload:{title:'Apple Breakfast',servings:4,diners:3,leftover:false,rawDinerIds:['secret']}},
 {type:'pantry_used',occurredAt:'2026-12-31T03:00:00Z',payload:{name:'apple',amount:1,unit:'each',category:'Produce',location:'Pantry Shelf 1'}},
 {type:'pantry_expired',occurredAt:'2026-12-30T03:00:00Z',payload:{name:'beans',amount:1,unit:'each',category:'Pantry',location:'Pantry Shelf 1'}}
]
test('history pagination and insights preserve unpriced purchases as unknown, not zero; no raw event data leaks',()=>{
 const page=projectHistory(query('history',{limit:'2'}),{history:history.slice(0,2),historyTotal:5},at)
 expect(page.total).toBe(5);expect(page.nextOffset).toBe(2);expect(page.coverage.complete).toBe(false)
 expect(page.rows[0]).toMatchObject({name:'apple',price:3.52});expect(page.rows[1]).toMatchObject({name:'milk',price:null})
 const report=projectHistory(query('insights'),{history,historyTotal:history.length},at)
 expect(report.rows[0]).toMatchObject({eventsInSource:5,eventsEvaluated:5,purchases:2,pricedPurchases:1,unpricedPurchases:1,recordedSpendUSD:3.52,cookedMeals:1,pantryUsed:1,pantryExpired:1,wasteRate:50})
 expect(report.coverage.complete).toBe(false)
 expect(JSON.stringify([page,report])).not.toMatch(/hidden|rawDinerIds|secret/)
 expect(()=>projectHistory(query('history',{limit:'2'}),{history:history.slice(0,1),historyTotal:5},at)).toThrow(ReadUnavailable)
 const invalid=projectHistory(query('history',{limit:'2'}),{history:[{bogus:true},history[0]],historyTotal:5},at)
 expect(invalid.nextOffset).toBe(2);expect(invalid.coverage.invalidRows).toBe(1)
})
test('no history records and no prices produce unknown spend, not $0; 5000 record cap marks insights partial',()=>{
 const empty=projectHistory(query('insights'),{history:[],historyTotal:0},at)
 expect(empty.rows[0]).toMatchObject({eventsInSource:0,recordedSpendUSD:null,wasteRate:null})
 const bounded=Array.from({length:5000},()=>history[2])
 const big=projectHistory(query('insights'),{history:bounded,historyTotal:5001},at)
 expect(big.coverage.complete).toBe(false);expect(big.coverage.reasons).toContain('insights derived from newest 5000 matching history events only')
})
test('route enforces server bearer, method and filters before loader, returns no underlying errors or unrestricted state',async()=>{
 const key='a'.repeat(64),calls:string[]=[]
 const handler=createExpandedReadHandler(async q=>{calls.push(q.op);if(q.op==='history')throw Error('DATABASE SECRET');return input},()=>key)
 async function invokeRoute(method:string,authorization:string|undefined,q:Record<string,unknown>){
  const r={method,headers:{authorization},query:q} as unknown as VercelRequest
  const capture:{status:number;headers:Record<string,string>;body:unknown}={status:0,headers:{},body:null}
  const res={setHeader:(k:string,v:string)=>{capture.headers[k]=v},status:(status:number)=>{capture.status=status;return res},json:(body:unknown)=>{capture.body=body;return res}} as unknown as VercelResponse
  await handler(r,res);return capture
 }
 expect((await invokeRoute('GET','TelloEmbed abc.def',{op:'recipe_details'})).status).toBe(401)
 expect((await invokeRoute('GET','Bearer '+'b'.repeat(64),{op:'recipe_details'})).status).toBe(401)
 expect((await invokeRoute('POST','Bearer '+key,{op:'shopping_list'})).status).toBe(405)
 expect((await invokeRoute('GET','Bearer '+key,{op:'recipe_details',include:'all'})).status).toBe(400)
 expect(calls).toHaveLength(0)
 const ok=await invokeRoute('GET','Bearer '+key,{op:'shopping_list'})
 expect(ok.status).toBe(200);expect(JSON.stringify(ok.body)).not.toMatch(/SECRET-NOT-RETURNED|private-a/)
 expect(ok.headers['Cache-Control']).toMatch(/no-store/)
 const failed=await invokeRoute('GET','Bearer '+key,{op:'history'});expect(failed.status).toBe(503);expect(JSON.stringify(failed.body)).not.toContain('DATABASE SECRET')
 expect((await invokeRoute('GET','Bearer '+key,{op:'capabilities'})).status).toBe(200)
 expect(calls).toEqual(['shopping_list','history'])
})
