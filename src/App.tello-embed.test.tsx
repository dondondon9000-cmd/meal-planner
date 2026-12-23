// @vitest-environment jsdom
import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import {cleanup,render,screen,waitFor,act} from '@testing-library/react'
vi.mock('./tello-bridge',async original=>({...await original<typeof import('./tello-bridge')>(),embeddedTello:()=>true}))
import App from './App'
import {TELLO_ORIGIN} from './tello-bridge'
const plain={recipes:[],members:[],slots:[],pantry:[],manualItems:[],groceryChecks:{},storeOverrides:{},preferences:{}}
beforeEach(()=>{localStorage.clear();window.scrollTo=vi.fn();window.matchMedia=vi.fn().mockReturnValue({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()})})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals()})
test('locked embedded app shows password gate, not demo data',async()=>{vi.stubGlobal('fetch',vi.fn(async()=>Response.json({persistence:'neon',authenticated:false})));render(<App/>);await waitFor(()=>expect(screen.getByText('Unlock the shared hearth')).toBeTruthy());expect(screen.queryByRole('button',{name:'Pantry'})).toBeNull()})
test('trusted Tello navigation opens real pantry and refreshes verified revision without writes',async()=>{
 let rev=1,entries:Record<string,unknown>={};const post=vi.spyOn(window,'postMessage').mockImplementation(()=>{});const fetcher=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  expect(init?.method||'GET').toBe('GET')
  if(String(input)==='/api/session')return Response.json({persistence:'neon',authenticated:true})
  if(String(input)==='/api/state')return Response.json({state:plain,revision:1})
  if(String(input)==='/api/pantry/draft')return Response.json({entries,revision:rev})
  throw Error('unexpected request')
 });vi.stubGlobal('fetch',fetcher);render(<App/>)
 await waitFor(()=>expect(screen.getByText(/Shared hearth · synced/)).toBeTruthy())
 await waitFor(()=>expect(fetcher.mock.calls.some(c=>String(c[0])==='/api/pantry/draft')).toBe(true))
 function nav(origin:string,data:object){window.dispatchEvent(new MessageEvent('message',{origin,source:window,data}))}
 act(()=>nav('https://wrong.example',{type:'tello-grocery-navigate',id:1,room:'pantry'}));expect(screen.queryByRole('heading',{name:'Enchanted Pantry'})).toBeNull()
 rev=2;entries={test:{id:'test',name:'Synthetic apples',amount:3,unit:'each',confirmed:false}}
 act(()=>nav(TELLO_ORIGIN,{type:'tello-grocery-navigate',id:2,room:'pantry',draftRevision:2}))
 await waitFor(()=>expect(screen.getByRole('heading',{name:'Enchanted Pantry'})).toBeTruthy())
 await waitFor(()=>expect(screen.getByLabelText(/Synthetic apples/i)).toBeTruthy(),{timeout:4500})
 await waitFor(()=>expect(post.mock.calls.some(([x,origin])=>String(origin)===TELLO_ORIGIN&&x.type==='tello-grocery-result'&&x.id===2&&x.ok===true)).toBe(true))
 expect(fetcher.mock.calls.every(([,i])=>!i?.method||i.method==='GET')).toBe(true)
})
