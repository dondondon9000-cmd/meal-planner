import {createHmac} from 'node:crypto'
import {canonical} from './tello-legacy-proof.js'
import {test,expect,vi,beforeEach} from 'vitest'
const db=vi.hoisted(()=>({sql:vi.fn(),state:null as any,entries:null as any,householdRevision:3,draftRevision:5,updates:0}))
vi.mock('@neondatabase/serverless',()=>({neon:()=>db.sql}))
vi.mock('./mealdb.js',()=>({searchMealDb:vi.fn(),lookupMealDb:vi.fn(async()=>({id:'mealdb-12345',title:'Fixture soup',description:'Soup',cuisine:'Flexible',minutes:20,cost:'$',servings:1,ingredients:[],instructions:['Cook'],sourceType:'Sourced recipe',color:'#fff'}))}))
import handler from '../tello-pantry.js'
const key='a'.repeat(64),proofKey='b'.repeat(64)
const sign=(body:unknown,secret=proofKey,expires=Date.now()+45000)=>{const nonce='fixture-claim-id-123456';return 'v1.'+expires+'.'+nonce+'.'+createHmac('sha256',secret).update('tello-legacy-confirmed:v1:'+expires+':'+nonce+':'+canonical(body)).digest('hex')}
const milk={id:'milk',name:'Milk',amount:1,unit:'gal',confirmed:true,location:'Fridge Shelf 1'}
const rice={id:'rice',name:'Rice',amount:2,unit:'lb',confirmed:false}
beforeEach(()=>{
 db.state={pantry:[milk],recipes:[],members:[],slots:[],manualItems:[],groceryChecks:{},storeOverrides:{},preferences:{}};db.entries={rice};db.householdRevision=3;db.draftRevision=5;db.updates=0;vi.stubEnv('TELLO_PANTRY_SERVICE_KEY',key);vi.stubEnv('TELLO_LEGACY_CONFIRMATION_KEY',proofKey);vi.stubEnv('DATABASE_URL','postgres://fixture.invalid/fixture');db.sql.mockReset()
 db.sql.mockImplementation(async(parts:TemplateStringsArray,...args:unknown[])=>{
  const q=parts.join('?').trim()
  if(/^create table|^insert into/i.test(q))return []
  if(q.startsWith('SELECT h.state'))return [{pantry:structuredClone(db.state.pantry),entries:structuredClone(db.entries),draft_revision:db.draftRevision,household_revision:db.householdRevision}]
  if(q.startsWith('WITH locked AS')&&q.includes('UPDATE household_pantry_draft')&&!q.includes('updated AS')){
   expect(q).toContain('clock_timestamp()');if(args[0]!==db.draftRevision||args[1]!==db.householdRevision||Number(args[2])<=Date.now())return []
   db.entries=JSON.parse(String(args[3]));db.draftRevision++;db.updates++;
   return [{entries:structuredClone(db.entries),revision:db.draftRevision}]
  }
  if(q.startsWith('WITH locked AS')&&q.includes('updated AS')){
   expect(args[0]).toBe(db.draftRevision);expect(args[1]).toBe(db.householdRevision);expect(q).toContain('clock_timestamp()');if(Number(args[2])<=Date.now())return []
   db.state.pantry=JSON.parse(String(args[3]));db.entries=JSON.parse(String(args[4]));db.householdRevision++;db.draftRevision++;db.updates++
   return [{state:structuredClone(db.state),entries:structuredClone(db.entries),draft_revision:db.draftRevision,household_revision:db.householdRevision}]
  }
  if(q.startsWith('select state, revision'))return [{state:structuredClone(db.state),revision:db.householdRevision,updated_at:null}]
  if(q.startsWith("SELECT state->'recipes' AS recipes,revision"))return [{recipes:structuredClone(db.state.recipes),revision:db.householdRevision}]
  if(q.startsWith('WITH locked AS')&&q.includes("UPDATE household_app_state SET state=jsonb_set(state,'{recipes}'")){expect(q).toContain('clock_timestamp()');if(args[0]!==db.householdRevision||Number(args[1])<=Date.now())return [];db.state.recipes=JSON.parse(String(args[2]));db.householdRevision++;db.updates++;return [{recipes:structuredClone(db.state.recipes),revision:db.householdRevision}]}
  if(q.startsWith("select state->'recipes' as recipes"))return [{recipes:structuredClone(db.state.recipes)}]
  if(q.startsWith('update household_app_state')){if(args[1]!==db.householdRevision)return [];db.state=JSON.parse(String(args[0]));db.householdRevision++;db.updates++;return [{revision:db.householdRevision,updated_at:null}]}
  throw Error('Unexpected SQL')
 })
})
async function call(query:Record<string,unknown>,method='GET',body?:unknown,proof=body?sign(body):undefined){
 let status=0,data:any;const res:any={setHeader(){},status(n:number){status=n;return this},json(x:unknown){data=x;return this}}
 await handler({method,query,headers:{authorization:'Bearer '+key,...(proof?{'x-tello-confirmation-proof':proof}:{})},body} as any,res)
 return{status,data}
}
const read=(scope='draft')=>call({op:'inventory',scope})
const mutate=(action:Record<string,unknown>)=>call({},'POST',{revision:db.draftRevision,householdRevision:db.householdRevision,...action})
test.each([
 [{op:'add_pending',name:'Eggs',amount:12,unit:'each'},'Eggs','add'],
 [{op:'remove_item',ids:['milk']},'Milk','remove'],
 [{op:'bulk_putaway',ids:['rice'],location:'Pantry Shelf 1'},'Rice','move'],
 [{op:'set_expiry',ids:['milk'],expiresAt:'2027-01-05'},'Milk','expiry']
] as const)('legacy actual pantry persistence %j',async(action,name,kind)=>{
 const before=await read(),official=await read('saved')
 expect(before.status).toBe(200);expect(db.updates).toBe(0)
 const stale=await mutate({...action,revision:4});expect(stale.status).toBe(409);expect(db.updates).toBe(0)
 const body={revision:db.draftRevision,householdRevision:db.householdRevision,...action};
 for(const proof of ['',sign(body,'c'.repeat(64)),sign(body,proofKey,Date.now()-1000),sign({...body,householdRevision:9})])expect((await call({},'POST',body,proof)).status).toBe(403);expect(db.updates).toBe(0)
 const r=await mutate({...action});expect(r.status).toBe(200);expect(r.data.verified).toBe(true)
 const after=await read(),item=after.data.items.find((x:any)=>x.name===name)
 if(kind==='add')expect(item).toMatchObject({name,amount:12,confirmed:false})
 if(kind==='remove')expect(item).toBeUndefined()
 if(kind==='move')expect(item).toMatchObject({confirmed:true,location:'Pantry Shelf 1'})
 if(kind==='expiry')expect(item).toMatchObject({expiresAt:'2027-01-05'})
 expect((await read('saved')).data.items).toEqual(official.data.items)
 expect((await mutate({...action,revision:5})).status).toBe(409);expect(db.updates).toBe(1)
})
test('legacy snapshot preview then CAS persists only confirmed rows and leaves waiting intact',async()=>{
 db.entries={rice:{...rice,confirmed:true,location:'Pantry Shelf 1'},milk:null,wait:{id:'wait',name:'Eggs',amount:1,unit:'each',confirmed:false}}
 const p=await call({op:'snapshot'});expect(p.status).toBe(200);expect(p.data.added[0].name).toBe('Rice');expect(p.data.removed[0].name).toBe('Milk');expect(db.updates).toBe(0)
 const stale=await mutate({op:'confirm_snapshot',householdRevision:2});expect(stale.status).toBe(409)
 const r=await mutate({op:'confirm_snapshot'});expect(r.status).toBe(200);expect(r.data.verified).toBe(true)
 expect((await read('saved')).data.items.map((x:any)=>x.name)).toEqual(['Rice'])
 expect((await read('waiting')).data.items.map((x:any)=>x.name)).toEqual(['Eggs'])
 expect((await mutate({op:'confirm_snapshot',householdRevision:3,revision:5})).status).toBe(409);expect(db.updates).toBe(1)
})
test('legacy sourced recipe save checks identity and duplicate; reads back persisted exact recipe',async()=>{
 const before=await call({op:'recipe_library'});expect(before.data.total).toBe(0)
 const p=await call({op:'recipe_preview',q:'mealdb-12345'});expect(p.status).toBe(200);const body={op:'save_recipe',id:'mealdb-12345',title:'Fixture soup',householdRevision:p.data.householdRevision,recipeDigest:p.data.recipeDigest};
 expect((await call({},'POST',body,'')).status).toBe(403);const wrong=await call({},'POST',{...body,title:'Wrong'});expect(wrong.status).toBe(409);expect(db.updates).toBe(0)
 const r=await call({},'POST',body);expect(r.status).toBe(200);expect(r.data.verified).toBe(true)
 expect((await call({op:'recipe_library'})).data.recipes[0]).toMatchObject({id:'mealdb-12345',title:'Fixture soup'})
 const again=await call({},'POST',body);expect(again.status).toBe(409);expect(db.updates).toBe(1)
})

test('proof expires during pantry read; no SQL write reached',async()=>{
 const body={op:'bulk_putaway',revision:5,householdRevision:3,ids:['rice'],location:'Pantry Shelf 1'},proof=sign(body,proofKey,Date.now()+100)
 const original=db.sql.getMockImplementation()!
 db.sql.mockImplementation(async(...args:any[])=>{if(String(args[0][0]).startsWith('SELECT h.state'))await new Promise(r=>setTimeout(r,120));return original(...args)})
 expect((await call({},'POST',body,proof)).status).toBe(403);expect(db.updates).toBe(0)
 expect(db.sql.mock.calls.some(([p])=>(p as string[]).join(' ').includes('UPDATE household'))).toBe(false)
})
test('proof expires during recipe source read; no SQL write reached',async()=>{
 const p=await call({op:'recipe_preview',q:'mealdb-12345'})
 const body={op:'save_recipe',id:'mealdb-12345',title:'Fixture soup',householdRevision:p.data.householdRevision,recipeDigest:p.data.recipeDigest},proof=sign(body,proofKey,Date.now()+100)
 const original=db.sql.getMockImplementation()!
 db.sql.mockImplementation(async(...args:any[])=>{if(String(args[0][0]).startsWith("SELECT state->'recipes' AS recipes,revision"))await new Promise(r=>setTimeout(r,120));return original(...args)})
 expect((await call({},'POST',body,proof)).status).toBe(409);expect(db.updates).toBe(0)
 expect(db.sql.mock.calls.some(([p])=>(p as string[]).join(' ').includes('UPDATE household'))).toBe(false)
})
test.each(['pantry','snapshot','recipe'])('database clock denies expiry while acquiring %s row locks',async(kind)=>{
 let body:any={op:'bulk_putaway',revision:5,householdRevision:3,ids:['rice'],location:'Pantry Shelf 1'}
 if(kind==='snapshot'){db.entries={rice:{...rice,confirmed:true,location:'Pantry Shelf 1'}};body={op:'confirm_snapshot',revision:5,householdRevision:3}}
 if(kind==='recipe'){const p=await call({op:'recipe_preview',q:'mealdb-12345'});body={op:'save_recipe',id:'mealdb-12345',title:'Fixture soup',householdRevision:p.data.householdRevision,recipeDigest:p.data.recipeDigest}}
 const proof=sign(body,proofKey,Date.now()+100),original=db.sql.getMockImplementation()!
 db.sql.mockImplementation(async(...args:any[])=>{if(String(args[0][0]).startsWith('WITH locked AS'))await new Promise(r=>setTimeout(r,120));return original(...args)})
 expect((await call({},'POST',body,proof)).status).toBe(409)
 expect(db.sql.mock.calls.some(([p])=>(p as string[]).join(' ').includes('clock_timestamp()'))).toBe(true)
 expect(db.updates).toBe(0);expect(db.householdRevision).toBe(3);expect(db.draftRevision).toBe(5)
})
