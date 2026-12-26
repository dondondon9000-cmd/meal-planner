import { describe,it,expect,vi } from 'vitest'
import { planControl, previewControl, commitControl } from './tello-household-control.js'
import { createHouseholdControlHandler } from '../tello-household-control.js'
const key='f'.repeat(64)
const fixture=()=>({revision:3,state:{manualItems:[{id:'a',name:'Tea',amount:1,unit:'box',category:'Other',store:'Walmart',checked:false,source:'manual'}],recipes:[{id:'r',title:'Soup',servings:2,ingredients:[{name:'Carrot',amount:2,unit:'each',category:'Produce'}]}],slots:[{id:'s',day:0,kind:'Dinner',recipeId:'r',diners:['m1','m2'],servings:2}],pantry:[],preferences:{cookingLimit:45},groceryChecks:{},storeOverrides:{}}})
describe('bounded exact household controls',()=>{
 it.each([
  [{op:'shopping_add',name:'Milk',amount:2,unit:'carton',store:'Mercado'},'manualItems'],
  [{op:'shopping_remove',id:'a'},'manualItems'],
  [{op:'shopping_store',id:'a',store:'Farmers Market'},'manualItems'],
  [{op:'recipe_favorite',id:'r',value:true},'recipes'],
  [{op:'recipe_rating',id:'r',value:4},'recipes'],
  [{op:'meal_remove',id:'s'},'slots'],
  [{op:'meal_move',id:'s',day:4},'slots'],
  [{op:'household_preference',field:'cookingLimit',value:60},'preferences'],
 ] as const)('plans exact change %j',(action,field)=>{
  const s=fixture(),before=JSON.stringify(s),p=previewControl(s,action,key,100)
  expect(p.verified).toBe(false);expect(p.changes.length).toBeGreaterThan(0)
  const result=commitControl(s,action,p.approval,key,101)
  expect(result.changes).toEqual(p.changes);expect(Object.keys(result.updates)).toEqual([field]);expect(JSON.stringify(s)).toBe(before)
 })
 it('spoken exact selectors bind unique rows and reject duplicates or partial names',()=>{
  const s=fixture()
  expect(planControl(s,{op:'shopping_remove',name:'tea'},'new').changes[0].before).toMatchObject({id:'a'})
  expect(planControl(s,{op:'recipe_rating',title:'Soup',value:3},'new').changes[0].before).toMatchObject({id:'r'})
  expect(planControl(s,{op:'meal_move',sourceDay:0,kind:'Dinner',day:4},'new').changes[0].before).toMatchObject({id:'s'})
  expect(()=>planControl(s,{op:'shopping_remove',name:'Te'},'new')).toThrow('ambiguous')
  s.state.manualItems.push({...s.state.manualItems[0],id:'b',store:'Mercado'})
  expect(()=>planControl(s,{op:'shopping_remove',name:'Tea'},'new')).toThrow('ambiguous')
  expect(planControl(s,{op:'shopping_remove',name:'Tea',sourceStore:'Mercado'},'new').changes[0].before).toMatchObject({id:'b'})
 })
 it('meal removal previews generated shopping side effects',()=>{const p=planControl(fixture(),{op:'meal_remove',id:'s'},'new');expect(p.changes).toHaveLength(2);expect(p.changes[1]).toMatchObject({field:'generated shopping row',before:{name:'Carrot'},after:null})})
 it('rejects occupied destination, dependent leftover, out of range and unsupported alterations',()=>{
  const s=fixture();s.state.slots.push({...s.state.slots[0],id:'s2',day:1})
  expect(()=>planControl(s,{op:'meal_move',id:'s',day:1},'new')).toThrow('Destination')
  expect(()=>planControl(s,{op:'meal_move',id:'s',day:7},'new')).toThrow()
  Object.assign(s.state.slots[1],{leftoverFrom:'s'});expect(()=>planControl(s,{op:'meal_remove',id:'s'},'new')).toThrow('dependent')
  expect(()=>planControl(s,{op:'shopping_check',id:'a'},'new')).toThrow()
  expect(()=>planControl(s,{op:'recipe_rating',id:'R',value:5},'new')).toThrow()
  expect(()=>planControl(s,{op:'household_preference',field:'__proto__',value:1},'new')).toThrow()
 })
 it('rejects changed action, revision, missing proof, altered token, expiration and replay',()=>{
  const s=fixture(),action={op:'shopping_remove',id:'a'},p=previewControl(s,action,key,100)
  for(const [f,a,t,now] of [[s,action,undefined,101],[s,action,p.approval+'x',101],[s,{...action,id:'b'},p.approval,101],[{...s,revision:4},action,p.approval,101],[s,action,p.approval,700000]] as const)
   expect(()=>commitControl(f,a,t,key,now)).toThrow()
 })
 it('route never writes preview, no proof, wrong key, conflict/replay; verifies saved actual changes',async()=>{
  let state=fixture();const save=vi.fn(async(updates,rev)=>{if(rev!==state.revision)return null;state={revision:rev+1,state:{...state.state,...updates}};return state})
  const h=createHouseholdControlHandler(async()=>state,save,()=>key)
  const invoke=async(body:unknown,bearer=key)=>{let status=0,data:any;const res:any={setHeader(){},status(n:number){status=n;return this},json(x:unknown){data=x;return this}};await h({method:'POST',query:{},headers:{authorization:'Bearer '+bearer},body} as any,res);return{status,data}}
  const action={op:'shopping_remove',id:'a'},p=await invoke({phase:'preview',action});expect(p.status).toBe(200);expect(save).not.toHaveBeenCalled()
  expect((await invoke({phase:'commit',action})).status).toBe(409)
  expect((await invoke({phase:'commit',action,approval:p.data.approval},'e'.repeat(64))).status).toBe(401)
  expect(save).not.toHaveBeenCalled()
  const c=await invoke({phase:'commit',action,approval:p.data.approval});expect(c.data.verified).toBe(true);expect(state.state.manualItems).toEqual([])
  expect((await invoke({phase:'commit',action,approval:p.data.approval})).status).toBe(409);expect(save).toHaveBeenCalledTimes(1)
 })
})
