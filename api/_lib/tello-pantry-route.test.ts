import {createHmac} from 'node:crypto'
import {canonical} from './tello-legacy-proof.js'
import { beforeEach, afterEach, test, expect, vi } from 'vitest'
import type { VercelRequest, VercelResponse } from '@vercel/node'
const mocks=vi.hoisted(()=>({sql:vi.fn(),ensure:vi.fn(),recipeRead:vi.fn(),recipeSave:vi.fn()}))
vi.mock('@neondatabase/serverless',()=>({neon:()=>mocks.sql}))
vi.mock('./db.js',()=>({ensureStateTable:mocks.ensure}))
vi.mock('./tello-recipe.js',()=>({recipeRead:mocks.recipeRead,recipeSave:mocks.recipeSave}))
vi.mock('./auth.js',()=>({noStore:vi.fn()}))
import handler from '../tello-pantry'
const key='f'.repeat(64),proofKey='e'.repeat(64)
const sign=(body:unknown)=>{const expiry=String(Date.now()+45000),nonce='fixture-claim-id-123456';return 'v1.'+expiry+'.'+nonce+'.'+createHmac('sha256',proofKey).update('tello-legacy-confirmed:v1:'+expiry+':'+nonce+':'+canonical(body)).digest('hex')}
const milk={id:'milk',name:'Milk',amount:1,unit:'gal',confirmed:true,location:'Fridge Shelf 1'}
const removed={id:'apples',name:'Apples',amount:2,unit:'each',confirmed:true,location:'Pantry Shelf 2'}
const rice={id:'rice',name:'Rice',amount:4,unit:'lb',confirmed:false}
const checked={id:'beans',name:'Beans',amount:5,unit:'can',confirmed:true,location:'Pantry Shelf 3'}
const moved={...milk,amount:2,location:'Fridge Shelf 3'}
const fixture={pantry:[milk,removed],entries:{milk:moved,apples:null,rice,beans:checked},household_revision:'46',draft_revision:'17'}
beforeEach(()=>{
 vi.stubEnv('TELLO_PANTRY_SERVICE_KEY',key);vi.stubEnv('TELLO_LEGACY_CONFIRMATION_KEY',proofKey)
 vi.stubEnv('DATABASE_URL','postgres://invalid.example/fixture-only')
 mocks.sql.mockReset();mocks.ensure.mockReset();mocks.recipeRead.mockReset();mocks.recipeSave.mockReset()
 mocks.sql.mockImplementation(async(parts:TemplateStringsArray)=>{
  const q=parts.join(' ')
  if(q.startsWith('SELECT h.state'))return [fixture]
  throw Error('Unexpected SQL in read-only fixture: '+q)
 })
})
afterEach(()=>vi.unstubAllEnvs())
async function call(query:Record<string,unknown>,method='GET',body?:unknown,authorization='Bearer '+key,proof=true){
 let code=200,data:unknown
 const req={query,method,body,headers:{authorization,...(body&&proof?{'x-tello-confirmation-proof':sign(body)}:{})}} as unknown as VercelRequest
 const res={status(n:number){code=n;return res},json(x:unknown){data=x;return res},setHeader(){return res}} as unknown as VercelResponse
 await handler(req,res)
 return {code,data}
}
test('real route sends one SELECT and exact saved/draft/waiting results with paired revisions',async()=>{
 const saved=await call({op:'inventory',scope:'saved'})
 expect(saved).toMatchObject({code:200,data:{scope:'saved',revision:17,draftRevision:17,householdRevision:46,total:2,items:[expect.objectContaining({id:'milk',amount:1}),expect.objectContaining({id:'apples'})]}})
 const draft=await call({op:'inventory',scope:'draft'})
 expect(draft).toMatchObject({code:200,data:{scope:'draft',total:3,items:[expect.objectContaining({id:'milk',amount:2}),expect.objectContaining({id:'rice',confirmed:false}),expect.objectContaining({id:'beans',confirmed:true})]}})
 expect(await call({op:'inventory'})).toEqual(draft)
 const pending=await call({op:'pending'})
 expect(pending).toMatchObject({code:200,data:{scope:'waiting',total:1,items:[expect.objectContaining({id:'rice'})]}})
 expect(await call({op:'inventory',scope:'waiting'})).toEqual(pending)
 expect(mocks.sql).toHaveBeenCalledTimes(5)
 expect(mocks.ensure).not.toHaveBeenCalled()
 for(const [parts] of mocks.sql.mock.calls){const sql=(parts as string[]).join(' ');expect(sql).toMatch(/JOIN household_pantry_draft/);expect(sql).not.toMatch(/\b(INSERT|UPDATE|CREATE|DELETE)\b/i)}
})
test('bad scopes or authorization avoid all SQL, missing source fails unavailable',async()=>{
 expect((await call({op:'inventory',scope:'saved'},'GET',undefined,'Bearer invalid')).code).toBe(401)
 expect((await call({op:'pending',scope:'saved'})).code).toBe(400)
 expect((await call({op:'inventory',scope:'saved',location:'invalid'})).code).toBe(400)
 expect(mocks.sql).not.toHaveBeenCalled()
 mocks.sql.mockResolvedValueOnce([])
 const missing=await call({op:'inventory',scope:'saved'})
 expect(missing.code).toBe(503);expect(missing.data).not.toHaveProperty('total');expect(mocks.ensure).not.toHaveBeenCalled()
})
test('snapshot preview never changes storage; reports matched revision and unchecked rows remain',async()=>{
 const p=await call({op:'snapshot'})
 expect(p).toMatchObject({code:200,data:{revision:17,draftRevision:17,householdRevision:46,total:2,remaining:1,added:[expect.objectContaining({id:'beans'})],removed:[expect.objectContaining({id:'apples'})],changed:[expect.objectContaining({id:'milk',amount:2})]}})
 expect(mocks.sql).toHaveBeenCalledTimes(1);expect(mocks.ensure).not.toHaveBeenCalled()
})
test('stale supplied household revision blocks mutation; legacy draft-only and unsigned putaway fail closed',async()=>{
 mocks.sql.mockImplementation(async(parts:TemplateStringsArray,...values:unknown[])=>{
  const sql=parts.join(' ')
  if(sql.startsWith('SELECT h.state'))return [fixture]
  if(/^CREATE |^INSERT /.test(sql))return []
  if(sql.includes('UPDATE household_pantry_draft')){
   expect(values[0]).toBe(17);expect(values[1]).toBe(46);expect(Number(values[2])).toBeGreaterThan(Date.now());expect(sql).toContain('clock_timestamp()')
   const entries=JSON.parse(String(values[3]))
   return [{entries,revision:'18'}]
  }
  throw Error('Unexpected SQL')
 })
 const stale=await call({},'POST',{op:'bulk_putaway',revision:17,householdRevision:45,ids:['rice'],location:'Pantry Shelf 1'})
 expect(stale.code).toBe(409)
 expect(mocks.sql.mock.calls.some(([p])=>(p as string[]).join(' ').startsWith('UPDATE '))).toBe(false)
 const body={op:'bulk_putaway',revision:17,householdRevision:46,ids:['rice'],location:'Pantry Shelf 1'}
 expect((await call({},'POST',body,'Bearer '+key,false)).code).toBe(403)
 expect((await call({},'POST',{...body,householdRevision:undefined})).code).toBe(403)
 const ok=await call({},'POST',body)
 expect(ok).toMatchObject({code:200,data:{ok:true,verified:true,revision:18,draftRevision:18,householdRevision:46,items:[expect.objectContaining({id:'rice',confirmed:true,location:'Pantry Shelf 1'})]}})
 expect(fixture.pantry).toEqual([milk,removed])
})

test('missing or malformed draft row does not block saved inventory; strict reads remain unavailable',async()=>{
 for(const bad of [{entries:null,draft_revision:null},{entries:{milk:{...milk,name:''}},draft_revision:'17'}]){
  mocks.sql.mockResolvedValue([{...fixture,...bad}])
  expect(await call({op:'inventory',scope:'saved'})).toMatchObject({code:200,data:{scope:'saved',draftAvailable:false,revision:null,draftRevision:null,householdRevision:46,total:2}})
  for(const q of [{op:'inventory'},{op:'pending'},{op:'snapshot'}])expect((await call(q)).code).toBe(503)
 }
 expect(mocks.ensure).not.toHaveBeenCalled()
})
test('missing optional draft relation falls back to official-only SQL without writes',async()=>{
 const absent=Object.assign(new Error('undefined table'),{code:'42P01'})
 mocks.sql.mockRejectedValueOnce(absent).mockResolvedValueOnce([{pantry:[milk],household_revision:'46'}])
 expect(await call({op:'inventory',scope:'saved'})).toMatchObject({code:200,data:{scope:'saved',draftAvailable:false,draftRevision:null,total:1}})
 expect(mocks.sql.mock.calls[0][0].join(' ')).toMatch(/LEFT JOIN/)
 expect(mocks.sql.mock.calls[1][0].join(' ')).not.toMatch(/JOIN|INSERT|UPDATE|CREATE|DELETE/)
 mocks.sql.mockRejectedValueOnce(absent)
 expect((await call({op:'pending'})).code).toBe(503)
 expect(mocks.ensure).not.toHaveBeenCalled()
})

test('scoped put-away requires exact owner proof and atomically commits only the approved selected item',async()=>{
 const body={op:'putaway_save',revision:17,householdRevision:46,ids:['rice'],location:'Pantry Shelf 1',expiresAt:'2027-01-01'};
 expect((await call({},'POST',body,'Bearer '+key,false)).code).toBe(403);expect(mocks.sql).not.toHaveBeenCalled();
 mocks.sql.mockImplementation(async(parts:TemplateStringsArray,...values:unknown[])=>{
  const q=parts.join(' ');if(q.startsWith('SELECT h.state'))return [fixture];
  expect(q).toContain('UPDATE household_app_state');expect(q).toContain('UPDATE household_pantry_draft');expect(q).toContain('clock_timestamp()');
  expect(values.slice(0,2)).toEqual([17,46]);const pantry=JSON.parse(String(values[3])),entries=JSON.parse(String(values[4]));
  expect(pantry).toEqual([milk,removed,{...rice,confirmed:true,location:'Pantry Shelf 1',expiresAt:'2027-01-01'}]);expect(entries).toEqual({milk:moved,apples:null,beans:checked});
  return [{state:{pantry},household_revision:'47',entries,draft_revision:'18'}];
 });
 const answer=await call({},'POST',body);expect(answer).toMatchObject({code:200,data:{verified:true,scope:'official scoped put-away',revision:18,householdRevision:47,items:[{id:'rice',location:'Pantry Shelf 1',expiresAt:'2027-01-01'}]}});
});

test('scoped direct intake proof and atomic official plus draft persistence',async()=>{
 const body={op:'intake_save',revision:17,householdRevision:46,items:[{name:'Test Milk',amount:1,unit:'gallon',expiresAt:'2027-01-01',location:'Fridge Shelf 1'},{name:'Test Butter',amount:4,unit:'stick',expiresAt:'2027-01-01',location:null}]}
 expect((await call({},'POST',body,'Bearer '+key,false)).code).toBe(403);expect(mocks.sql).not.toHaveBeenCalled();
 mocks.sql.mockImplementation(async(parts:TemplateStringsArray,...values:unknown[])=>{
  const q=parts.join(' ');if(q.startsWith('SELECT h.state'))return [fixture];
  expect(q).toContain('UPDATE household_app_state');expect(q).toContain('UPDATE household_pantry_draft');expect(q).toContain('clock_timestamp()');
  expect(values.slice(0,2)).toEqual([17,46]);const pantry=JSON.parse(String(values[3])),entries=JSON.parse(String(values[4]));
  expect(pantry).toEqual([milk,removed,expect.objectContaining({name:'Test Milk',location:'Fridge Shelf 1',confirmed:true})]);
  expect(entries).toMatchObject(fixture.entries);expect(Object.values(entries)).toContainEqual(expect.objectContaining({name:'Test Butter',confirmed:false}));
  return [{state:{pantry},household_revision:'47',entries,draft_revision:'18'}];
 });
 expect(await call({},'POST',body)).toMatchObject({code:200,data:{verified:true,scope:'scoped grocery intake',revision:18,householdRevision:47,items:[{name:'Test Milk',location:'Fridge Shelf 1',expiresAt:'2027-01-01'},{name:'Test Butter',location:null,expiresAt:'2027-01-01'}]}})
});

test('quantity correction writes only exact saved record and preserves date, shelf, unit, and other drafts',async()=>{
 const original={...milk,expiresAt:'2027-01-31',note:'preserve',fullness:'half'}
 const clean={pantry:[original,removed],entries:{apples:null,rice,beans:checked},household_revision:'46',draft_revision:'17'}
 const body={op:'quantity_save',id:'milk',beforeAmount:1,amount:3,unit:'gal',revision:17,householdRevision:46}
 expect((await call({},'POST',body,'Bearer '+key,false)).code).toBe(403)
 expect(mocks.sql).not.toHaveBeenCalled()
 mocks.sql.mockImplementation(async(parts:TemplateStringsArray,...values:unknown[])=>{
  const q=parts.join(' ');if(q.startsWith('SELECT h.state'))return [clean]
  expect(q).toContain('UPDATE household_app_state');expect(q).toContain('UPDATE household_pantry_draft');expect(q).toContain('clock_timestamp()')
  expect(values.slice(0,2)).toEqual([17,46])
  const pantry=JSON.parse(String(values[3])),entries=JSON.parse(String(values[4]))
  expect(pantry).toEqual([{...original,amount:3},removed]);expect(entries).toEqual(clean.entries)
  return [{state:{pantry},household_revision:'47',entries,draft_revision:'18'}]
 })
 expect(await call({},'POST',body)).toMatchObject({code:200,data:{verified:true,scope:'scoped quantity correction',revision:18,householdRevision:47,items:[{id:'milk',amount:3,unit:'gal',location:'Fridge Shelf 1',expiresAt:'2027-01-31'}]}})
})
test('quantity correction refuses conflicts, checked unsaved items, stale quantities and changed units before updating',async()=>{
 const body={op:'quantity_save',id:'milk',beforeAmount:2,amount:3,unit:'gal',revision:17,householdRevision:46}
 for(const change of [{},{id:'beans',beforeAmount:5,unit:'can'},{id:'rice',beforeAmount:3,unit:'lb'},{id:'rice',beforeAmount:4,unit:'kg'},{id:'rice',beforeAmount:4,unit:'lb',amount:0},{id:'rice',beforeAmount:4,unit:'lb',location:'Pantry Shelf 1'}]){
  expect((await call({},'POST',{...body,...change})).code).toBe(400)
 }
 expect(mocks.sql.mock.calls.every(([p])=>(p as string[]).join(' ').startsWith('SELECT h.state'))).toBe(true)
})
test('unassigned quantity correction changes draft only and retains other records',async()=>{
 const body={op:'quantity_save',id:'rice',beforeAmount:4,amount:3,unit:'lb',revision:17,householdRevision:46}
 mocks.sql.mockImplementation(async(parts:TemplateStringsArray,...values:unknown[])=>{
  const q=parts.join(' ');if(q.startsWith('SELECT h.state'))return [fixture]
  const pantry=JSON.parse(String(values[3])),entries=JSON.parse(String(values[4]))
  expect(pantry).toEqual(fixture.pantry);expect(entries).toEqual({...fixture.entries,rice:{...rice,amount:3}})
  return [{state:{pantry},household_revision:'47',entries,draft_revision:'18'}]
 })
 expect(await call({},'POST',body)).toMatchObject({code:200,data:{verified:true,scope:'scoped quantity correction',items:[{id:'rice',amount:3,confirmed:false,location:null}]}})
})
