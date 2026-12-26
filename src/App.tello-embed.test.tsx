// @vitest-environment jsdom
import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import {cleanup,render,screen,waitFor,act,fireEvent} from '@testing-library/react'
vi.mock('./tello-bridge',async original=>({...await original<typeof import('./tello-bridge')>(),embeddedTello:()=>true}))
import App from './App'
import {TELLO_ORIGIN} from './tello-bridge'
const plain={recipes:[],members:[],slots:[],pantry:[],manualItems:[],groceryChecks:{},storeOverrides:{},preferences:{}}
beforeEach(()=>{localStorage.clear();window.scrollTo=vi.fn();window.matchMedia=vi.fn().mockReturnValue({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()})})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals()})
function grant(post:{mock:{calls:unknown[][]}},valid=true){
 const request=post.mock.calls.map(([msg])=>msg as {type?:string;nonce?:string}).find(msg=>msg?.type==='tello-grocery-auth-request')
 expect(request?.nonce).toBeTruthy()
 act(()=>window.dispatchEvent(new MessageEvent('message',{origin:valid?TELLO_ORIGIN:'https://evil.example',source:window,data:{type:'tello-grocery-auth-grant',nonce:request?.nonce,token:'eyJ0ZXN0IjoxfQ.'+'a'.repeat(64),expiresAt:Date.now()+240000}})))
}
test('embedded app waits for authenticated Tello and never exposes demo data or prompts for password',async()=>{
 const post=vi.spyOn(window,'postMessage').mockImplementation(()=>{});const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);render(<App/>)
 await waitFor(()=>expect(screen.getByText('Connecting through Donny Tello…')).toBeTruthy())
 grant(post,false);expect(fetcher).not.toHaveBeenCalled();expect(screen.queryByRole('button',{name:'Pantry'})).toBeNull()
 expect(screen.queryByText('Unlock the shared hearth')).toBeNull()
})
test('trusted Tello navigation opens real pantry and refreshes verified revision without writes',async()=>{
 let rev=1,entries:Record<string,unknown>={};const post=vi.spyOn(window,'postMessage').mockImplementation(()=>{});const fetcher=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  expect(init?.method||'GET').toBe('GET')
  expect(new Headers(init?.headers).get('Authorization')).toMatch(/^TelloEmbed /);expect(init?.credentials).toBe('omit')
  if(String(input)==='/api/state')return Response.json({state:plain,revision:1})
  if(String(input)==='/api/pantry/draft')return Response.json({entries,revision:rev})
  throw Error('unexpected request')
 });vi.stubGlobal('fetch',fetcher);render(<App/>);grant(post)
 await waitFor(()=>expect(screen.getByText(/Shared hearth · synced/)).toBeTruthy())
 await waitFor(()=>expect(fetcher.mock.calls.some(c=>String(c[0])==='/api/pantry/draft')).toBe(true))
 function nav(origin:string,data:object){window.dispatchEvent(new MessageEvent('message',{origin,source:window,data}))}
 act(()=>nav('https://wrong.example',{type:'tello-grocery-navigate',id:1,room:'pantry'}));expect(screen.queryByRole('heading',{name:'Enchanted Pantry'})).toBeNull()
 rev=2;entries={test:{id:'test',name:'Synthetic apples',amount:3,unit:'packet',confirmed:false}}
 act(()=>nav(TELLO_ORIGIN,{type:'tello-grocery-navigate',id:2,room:'pantry',draftRevision:2}))
 await waitFor(()=>expect(screen.getByRole('heading',{name:'Enchanted Pantry'})).toBeTruthy())
 await waitFor(()=>expect(screen.getByRole('checkbox',{name:/Synthetic apples.*packet/i})).toBeTruthy(),{timeout:4500});fireEvent.click(screen.getByRole('button',{name:'Edit items in this list'}));expect(screen.getByDisplayValue('packet')).toBeTruthy()
 await waitFor(()=>expect(post.mock.calls.some(([x,origin])=>String(origin)===TELLO_ORIGIN&&x.type==='tello-grocery-result'&&x.id===2&&x.ok===true)).toBe(true))
 expect(fetcher.mock.calls.every(([,i])=>!i?.method||i.method==='GET')).toBe(true)
})

test('awaited sync acknowledges superseded commands while manual room announcements track actual transitions',async()=>{
 const post=vi.spyOn(window,'postMessage').mockImplementation(()=>{})
 let release:(r:Response)=>void=()=>{}, delayed=false
 const fetcher=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  expect(init?.method||'GET').toBe('GET')
  if(String(input)==='/api/state'){
   if(delayed)return new Promise<Response>(resolve=>{release=resolve;delayed=false})
   return Response.json({state:plain,revision:1})
  }
  if(String(input)==='/api/pantry/draft')return Response.json({entries:{},revision:1})
  throw Error('unexpected request')
 })
 vi.stubGlobal('fetch',fetcher);render(<App/>);grant(post)
 await waitFor(()=>expect(screen.getByText(/Shared hearth · synced/)).toBeTruthy())
 const navigate=(id:number,room:string,extra={})=>act(()=>window.dispatchEvent(new MessageEvent('message',{origin:TELLO_ORIGIN,source:window,data:{type:'tello-grocery-navigate',id,room,...extra}})))
 const messages=()=>post.mock.calls.filter(([,origin])=>String(origin)===TELLO_ORIGIN).map(([message])=>message)
 delayed=true
 navigate(10,'pantry',{householdRevision:2})
 await waitFor(()=>expect(screen.getByRole('heading',{name:'Enchanted Pantry'})).toBeTruthy())
 fireEvent.click(screen.getByRole('button',{name:'Insights'}))
 fireEvent.click(screen.getByRole('button',{name:'Pantry'}))
 expect(messages().filter(x=>x.type==='tello-grocery-view')).toEqual([{type:'tello-grocery-view',id:10,room:'insights',authenticated:true},{type:'tello-grocery-view',id:10,room:'pantry',authenticated:true}])
 await act(async()=>release(Response.json({state:plain,revision:2})))
 await waitFor(()=>expect(messages()).toContainEqual({type:'tello-grocery-result',id:10,room:'pantry',ok:false,synced:false,stale:true,revisionSync:{householdRevision:2,verified:true}}))
 navigate(10,'recipes')
 expect(messages()).toContainEqual({type:'tello-grocery-result',id:10,room:'recipes',ok:false,synced:false,stale:true})
 navigate(9,'household')
 expect(messages()).toContainEqual({type:'tello-grocery-result',id:9,room:'household',ok:false,synced:false,stale:true})
 navigate(11,'household')
 expect(messages()).toContainEqual({type:'tello-grocery-result',id:11,room:'household',ok:true,synced:true})
 expect(fetcher.mock.calls.every(([,i])=>!i?.method||i.method==='GET')).toBe(true)
})
