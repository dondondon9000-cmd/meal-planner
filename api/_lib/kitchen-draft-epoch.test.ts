import {beforeEach,afterEach,expect,test,vi} from 'vitest'
import type {VercelRequest,VercelResponse} from '@vercel/node'
const m=vi.hoisted(()=>({sql:vi.fn(),ensure:vi.fn(),read:vi.fn()}))
vi.mock('@neondatabase/serverless',()=>({neon:()=>m.sql}))
vi.mock('./auth.js',()=>({noStore:vi.fn(),requireSession:()=>true,requireSameOrigin:()=>true}))
vi.mock('./db.js',()=>({ensureStateTable:m.ensure,readState:m.read}))
import handler from '../pantry/draft'
const item={id:'fixture',name:'Fixture milk',amount:1,unit:'gallon',confirmed:false}
let epoch=1
beforeEach(()=>{vi.stubEnv('DATABASE_URL','postgres://fixture.invalid/test');epoch=1;m.sql.mockReset();m.ensure.mockResolvedValue(undefined);m.read.mockResolvedValue({state:{pantry:[]},revision:11});m.sql.mockImplementation(async(parts:TemplateStringsArray)=>{const q=parts.join(' ');if(q.startsWith('SELECT entries'))return [{entries:{},revision:8,clear_epoch:epoch}];if(q.startsWith('UPDATE household_pantry_draft'))return [{entries:{fixture:item},revision:9,clear_epoch:epoch}];return []})});afterEach(()=>vi.unstubAllEnvs())
async function call(method:string,body:unknown){let code=200,data:any;await handler({method,body} as VercelRequest,{status(n:number){code=n;return this},json(v:unknown){data=v;return this}} as unknown as VercelResponse);return {code,data}}
const writes=()=>m.sql.mock.calls.filter(([p])=>(p as TemplateStringsArray).join(' ').match(/UPDATE household_pantry_draft/))
test('old draft client cannot write or confirm against a newer clear epoch',async()=>{for(const clearEpoch of [undefined,0]){expect((await call('PATCH',{revision:8,changes:{fixture:item},clearEpoch})).code).toBe(409);expect((await call('POST',{action:'confirm',revision:8,householdRevision:11,clearEpoch})).code).toBe(409)}expect(writes()).toHaveLength(0);expect(await call('PATCH',{revision:8,clearEpoch:1,changes:{fixture:item}})).toMatchObject({code:200,data:{clearEpoch:1,revision:9}});expect(writes()).toHaveLength(1)})
test('legacy client remains compatible before first clear',async()=>{epoch=0;expect(await call('PATCH',{revision:8,changes:{fixture:item}})).toMatchObject({code:200,data:{clearEpoch:0,revision:9}})})
