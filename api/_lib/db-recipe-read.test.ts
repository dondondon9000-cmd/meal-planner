import {afterEach,beforeEach,expect,test,vi} from 'vitest'
const mocks=vi.hoisted(()=>({sql:vi.fn()}))
vi.mock('@neondatabase/serverless',()=>({neon:()=>mocks.sql}))
import {readExistingRecipeLibrary,readExistingRecipeMatchState} from './db'
const recipe={id:'fixture',title:'Fixture stew'},pantry=[{id:'fixture2',name:'Bean'}],members=[]
beforeEach(()=>{vi.stubEnv('DATABASE_URL','postgres://invalid.example/fixture-only');mocks.sql.mockReset()})
afterEach(()=>vi.unstubAllEnvs())
test('library reads exactly one recipe-only SELECT; matching reads exactly the three allowlisted fields',async()=>{
 mocks.sql.mockResolvedValueOnce([{recipes:[recipe]}]).mockResolvedValueOnce([{recipes:[recipe],pantry,members}])
 expect(await readExistingRecipeLibrary()).toEqual([recipe])
 expect(await readExistingRecipeMatchState()).toEqual({recipes:[recipe],pantry,members})
 expect(mocks.sql).toHaveBeenCalledTimes(2)
 const sql=mocks.sql.mock.calls.map(([parts])=>(parts as string[]).join(' ').toLowerCase())
 expect(sql[0]).toMatch(/select state->'recipes' as recipes/)
 expect(sql[0]).not.toMatch(/pantry|members|\bstate,|\bcreate|\binsert|\bupdate|\bdelete/)
 expect(sql[1]).toMatch(/state->'recipes'.*state->'pantry'.*state->'members'/s)
 expect(sql[1]).not.toMatch(/\bstate,|\bcreate|\binsert|\bupdate|\bdelete/)
})
test('missing table, missing row and malformed source fail; genuine empty persisted arrays remain valid',async()=>{
 mocks.sql.mockRejectedValueOnce(new Error('missing relation')).mockResolvedValueOnce([]).mockResolvedValueOnce([{recipes:{}}]).mockResolvedValueOnce([{recipes:[],pantry:[],members:null}]).mockResolvedValueOnce([{recipes:[]}]).mockResolvedValueOnce([{recipes:[],pantry:[],members:[]}])
 await expect(readExistingRecipeLibrary()).rejects.toThrow()
 await expect(readExistingRecipeMatchState()).rejects.toThrow()
 await expect(readExistingRecipeLibrary()).rejects.toThrow()
 await expect(readExistingRecipeMatchState()).rejects.toThrow()
 expect(await readExistingRecipeLibrary()).toEqual([])
 expect(await readExistingRecipeMatchState()).toEqual({recipes:[],pantry:[],members:[]})
 for(const [parts] of mocks.sql.mock.calls)expect((parts as string[]).join(' ')).not.toMatch(/\b(create|insert|update|delete)\b/i)
})
