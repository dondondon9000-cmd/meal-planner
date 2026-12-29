// @vitest-environment jsdom
import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import {cleanup,render,screen,waitFor,act,fireEvent} from '@testing-library/react'
vi.mock('./tello-bridge',async original=>({...await original<typeof import('./tello-bridge')>(),embeddedTello:()=>true}))
import App from './App'
import {TELLO_ORIGIN} from './tello-bridge'
const initialScrollIntoView=Object.getOwnPropertyDescriptor(window.HTMLElement.prototype,'scrollIntoView')
const plain={recipes:[],members:[],slots:[],pantry:[],manualItems:[],groceryChecks:{},storeOverrides:{},preferences:{}}
beforeEach(()=>{localStorage.clear();window.scrollTo=vi.fn();window.matchMedia=vi.fn().mockReturnValue({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()})})
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();if(initialScrollIntoView)Object.defineProperty(window.HTMLElement.prototype,'scrollIntoView',initialScrollIntoView);else Reflect.deleteProperty(window.HTMLElement.prototype,'scrollIntoView')})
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
test('exact item navigation displays the authenticated saved record and acknowledges actual rendered dialog without writes',async()=>{
 const post=vi.spyOn(window,'postMessage').mockImplementation(()=>{})
 const items=[{id:'onion-old',name:'onion',amount:5,unit:'each',confirmed:true,location:'Pantry Shelf 2',expiresAt:'2027-01-01'},{id:'onion-new',name:'onion',amount:1,unit:'each',confirmed:true,location:'Pantry Shelf 1',expiresAt:'2026-12-31'}]
 const fetcher=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  expect(init?.method||'GET').toBe('GET')
  if(String(input)==='/api/state')return Response.json({state:{...plain,pantry:items},revision:100})
  if(String(input)==='/api/pantry/draft')return Response.json({entries:{},revision:20})
  throw Error('unexpected request')
 })
 vi.stubGlobal('fetch',fetcher);render(<App/>);grant(post)
 await waitFor(()=>expect(screen.getByText(/Shared hearth · synced/)).toBeTruthy())
 const nav=(id:number,focusItemId:string)=>act(()=>window.dispatchEvent(new MessageEvent('message',{origin:TELLO_ORIGIN,source:window,data:{type:'tello-grocery-navigate',id,room:'pantry',householdRevision:100,focusItemId}})))
 nav(20,'onion-new')
 const dialog=await screen.findByRole('dialog',{name:'Saved grocery item'})
 expect(dialog.getAttribute('data-tello-focused-grocery')).toBe('onion-new')
 expect(dialog.textContent).toContain('1 each');expect(dialog.textContent).toContain('Pantry Shelf 1');expect(dialog.textContent).toContain('2026-12-31');expect(dialog.textContent).not.toContain('Pantry Shelf 2')
 await waitFor(()=>expect(post.mock.calls.some(([m])=>m.type==='tello-grocery-focus-result'&&m.id===20&&m.focusItemId==='onion-new'&&m.ok===true)).toBe(true))
 nav(21,'missing')
 await waitFor(()=>expect(post.mock.calls.some(([m])=>m.type==='tello-grocery-focus-result'&&m.id===21&&m.ok===false)).toBe(true))
 expect(screen.queryByRole('dialog',{name:'Saved grocery item'})).toBeNull()
 expect(fetcher.mock.calls.every(([,init])=>!init?.method||init.method==='GET')).toBe(true)
},15000)

test('waiting-list navigation focuses the list even when empty, and replies only with actual section focus',async()=>{
 const scroll=vi.fn();window.HTMLElement.prototype.scrollIntoView=scroll
 const post=vi.spyOn(window,'postMessage').mockImplementation(()=>{});const fetcher=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  expect(init?.method||'GET').toBe('GET')
  if(String(input)==='/api/state')return Response.json({state:plain,revision:100})
  if(String(input)==='/api/pantry/draft')return Response.json({entries:{},revision:20})
  throw Error('unexpected request')
 });vi.stubGlobal('fetch',fetcher);render(<App/>);grant(post)
 await waitFor(()=>expect(screen.getByText(/Shared hearth · synced/)).toBeTruthy());await waitFor(()=>expect(fetcher.mock.calls.some(c=>String(c[0])==='/api/pantry/draft')).toBe(true))
 act(()=>window.dispatchEvent(new MessageEvent('message',{origin:TELLO_ORIGIN,source:window,data:{type:'tello-grocery-navigate',id:80,room:'pantry',focusSection:'needs_location'}})))
 const section=await screen.findByRole('region',{name:'Unassigned location list'});expect(section.textContent).toContain('No groceries need a location.');expect(document.activeElement).toBe(section);expect(scroll).toHaveBeenCalled()
 await waitFor(()=>expect(post.mock.calls.some(([m])=>m.type==='tello-grocery-result'&&m.id===80&&m.focusSection==='needs_location'&&m.sectionFocused===true&&m.ok===true)).toBe(true));expect(fetcher.mock.calls.every(([,init])=>!init?.method||init.method==='GET')).toBe(true)
})

test('waiting-list section cannot acknowledge an empty placeholder before the authenticated draft arrives',async()=>{
 window.HTMLElement.prototype.scrollIntoView=vi.fn();let resolveDraft:(r:Response)=>void=()=>{};
 const pending=new Promise<Response>(r=>{resolveDraft=r});const post=vi.spyOn(window,'postMessage').mockImplementation(()=>{});
 const fetcher=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{expect(init?.method||'GET').toBe('GET');if(String(input)==='/api/state')return Response.json({state:plain,revision:100});if(String(input)==='/api/pantry/draft')return pending;throw Error('unexpected request')});vi.stubGlobal('fetch',fetcher);render(<App/>);grant(post);
 await waitFor(()=>expect(screen.getByText(/Shared hearth · synced/)).toBeTruthy());await waitFor(()=>expect(fetcher.mock.calls.some(c=>String(c[0])==='/api/pantry/draft')).toBe(true));
 act(()=>window.dispatchEvent(new MessageEvent('message',{origin:TELLO_ORIGIN,source:window,data:{type:'tello-grocery-navigate',id:81,room:'pantry',focusSection:'needs_location'}})));
 await screen.findByRole('region',{name:'Unassigned location list'});expect(post.mock.calls.some(([m])=>m.type==='tello-grocery-result'&&m.id===81&&m.ok===true)).toBe(false);
 await act(async()=>resolveDraft(Response.json({entries:{fixture:{id:'fixture',name:'Synthetic pears',amount:2,unit:'bag',confirmed:false}},revision:21})));
 await waitFor(()=>expect(post.mock.calls.some(([m])=>m.type==='tello-grocery-result'&&m.id===81&&m.sectionFocused===true&&m.ok===true)).toBe(true));expect(screen.getByRole('region',{name:'Unassigned location list'}).textContent).toContain('Synthetic pears');
});
test('clear-kitchen voice navigation only opens the native review, never requests a write or a preview before choice',async()=>{
 window.HTMLElement.prototype.scrollIntoView=vi.fn();const post=vi.spyOn(window,'postMessage').mockImplementation(()=>{});const fetcher=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{expect(init?.method||'GET').toBe('GET');if(String(input)==='/api/state')return Response.json({state:plain,revision:100});if(String(input)==='/api/pantry/draft')return Response.json({entries:{},revision:21});throw Error('unexpected request')});vi.stubGlobal('fetch',fetcher);render(<App/>);grant(post);await waitFor(()=>expect(screen.getByText(/Shared hearth · synced/)).toBeTruthy());await waitFor(()=>expect(fetcher.mock.calls.some(c=>String(c[0])==='/api/pantry/draft')).toBe(true));act(()=>window.dispatchEvent(new MessageEvent('message',{origin:TELLO_ORIGIN,source:window,data:{type:'tello-grocery-navigate',id:90,room:'pantry',focusSection:'clear_kitchen'}})));await screen.findByRole('dialog',{name:'Protected kitchen review'});await waitFor(()=>expect(post.mock.calls.some(([m])=>m.type==='tello-grocery-result'&&m.id===90&&m.focusSection==='clear_kitchen'&&m.sectionFocused===true)).toBe(true));expect(fetcher.mock.calls.every(([url])=>!String(url).includes('/clear'))).toBe(true);fireEvent.click(screen.getByRole('button',{name:'Cancel, keep my groceries'}));expect(screen.queryByRole('dialog',{name:'Protected kitchen review'})).toBeNull();expect(fetcher.mock.calls.every(([,init])=>!init?.method||init.method==='GET')).toBe(true)
});
