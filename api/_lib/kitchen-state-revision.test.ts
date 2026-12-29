import {beforeEach,expect,test,vi} from 'vitest'
import type {VercelRequest,VercelResponse} from '@vercel/node'
const m=vi.hoisted(()=>({write:vi.fn(),read:vi.fn()}))
vi.mock('./db.js',()=>({writeState:m.write,readState:m.read}))
vi.mock('./auth.js',()=>({noStore:vi.fn(),requireSession:()=>true,requireSameOrigin:()=>true}))
import handler from '../state'
const state={recipes:[],members:[],slots:[],pantry:[],manualItems:[],groceryChecks:{},storeOverrides:{},preferences:{}}
beforeEach(()=>{m.write.mockReset();m.read.mockReset()})
async function call(revision:unknown){let code=200;await handler({method:'PUT',body:{state,revision}} as VercelRequest,{status(n:number){code=n;return this},json(){return this}} as unknown as VercelResponse);return code}
test('full-state writes must provide valid revision; old unversioned request cannot overwrite clear',async()=>{for(const rev of [undefined,0,-1,'7',1.5])expect(await call(rev)).toBe(400);expect(m.write).not.toHaveBeenCalled();m.write.mockResolvedValueOnce(null);m.read.mockResolvedValueOnce({state,revision:8});expect(await call(7)).toBe(409);expect(m.write).toHaveBeenCalledWith(state,7);m.write.mockResolvedValueOnce({revision:9});expect(await call(8)).toBe(200)})
