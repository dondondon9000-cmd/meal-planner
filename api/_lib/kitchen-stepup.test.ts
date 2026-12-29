import {beforeEach,afterEach,expect,test,vi} from 'vitest'
import type {VercelRequest,VercelResponse} from '@vercel/node'
const m=vi.hoisted(()=>({sql:vi.fn(),verify:vi.fn()}))
vi.mock('@neondatabase/serverless',()=>({neon:()=>m.sql}))
vi.mock('./auth.js',()=>({requireKitchenPassword:m.verify}))
import {requireLimitedKitchenPassword} from './kitchen-stepup'
beforeEach(()=>{m.sql.mockReset();m.verify.mockReset();m.verify.mockReturnValue(true);vi.stubEnv('DATABASE_URL','postgres://example.invalid/fixture')});afterEach(()=>vi.unstubAllEnvs())
async function call(password:unknown){let code=200,headers:Record<string,string>={};const res={setHeader(k:string,v:string){headers[k]=v;return this},status(n:number){code=n;return this},json(){return this}} as unknown as VercelResponse;const allowed=await requireLimitedKitchenPassword({body:{password}} as VercelRequest,res);return {allowed,code,headers}}
test('reservation before password check, no password in database',async()=>{m.sql.mockResolvedValue([{attempts:1}]);expect(await call('fixture-password')).toMatchObject({allowed:true});expect(m.sql).toHaveBeenCalledOnce();expect(JSON.stringify(m.sql.mock.calls)).not.toContain('fixture-password');expect(m.verify).toHaveBeenCalledOnce()})
test('rate limit or unavailable database never checks password',async()=>{m.sql.mockResolvedValueOnce([]).mockRejectedValueOnce(Error('offline'));expect(await call('fixture')).toMatchObject({allowed:false,code:429,headers:{'Retry-After':'300'}});expect(await call('fixture')).toMatchObject({allowed:false,code:503});expect(m.verify).not.toHaveBeenCalled()})
test('malformed password attempt has no reservation or verification',async()=>{expect(await call('')).toMatchObject({allowed:false,code:400});expect(m.sql).not.toHaveBeenCalled();expect(m.verify).not.toHaveBeenCalled()})
