// @vitest-environment jsdom
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import App from './App'
const state={recipes:[],members:[],slots:[],pantry:[],manualItems:[],groceryChecks:{},storeOverrides:{},preferences:{}}
beforeEach(()=>{localStorage.clear();window.scrollTo=vi.fn();window.matchMedia=vi.fn().mockReturnValue({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()})})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
test('two ordinary edits during a delayed first save serialize and use the verified next revision',async()=>{
 let firstResolve:(r:Response)=>void=()=>{},server:any=structuredClone(state),revision=10;const writes:any[]=[]
 vi.stubGlobal('fetch',vi.fn(async(input,init)=>{
  const path=String(input)
  if(path==='/api/session')return Response.json({authenticated:true,persistence:'neon'})
  if(path==='/api/pantry/draft')return Response.json({entries:{},revision:1,clearEpoch:0})
  if(path==='/api/state'&&init?.method==='PUT'){
   const b=JSON.parse(String(init.body));writes.push(b)
   if(writes.length===1)return new Promise<Response>(resolve=>{firstResolve=r=>{server=b.state;revision=11;resolve(r)}})
   expect(b.revision).toBe(revision);server=b.state;revision++;return Response.json({revision})
  }
  if(path==='/api/state')return Response.json({state:server,revision})
  throw Error('unexpected request')
 }))
 render(<App/>);await screen.findByText(/Shared hearth · synced/)
 fireEvent.click(screen.getByRole('button',{name:'Open settings'}))
 fireEvent.change(screen.getByLabelText('Preferred cuisines'),{target:{value:'Mediterranean'}})
 await waitFor(()=>expect(writes.length).toBe(1),{timeout:2500})
 expect(writes[0].revision).toBe(10)
 fireEvent.change(screen.getByLabelText('Weeknight cooking limit'),{target:{value:'60'}})
 await act(async()=>{await new Promise(r=>setTimeout(r,850))})
 expect(writes.length).toBe(1)
 await act(async()=>firstResolve(Response.json({revision:11})))
 await waitFor(()=>expect(writes.length).toBe(2),{timeout:2500})
 expect(writes[1].revision).toBe(11)
 expect(writes[1].state.preferences).toMatchObject({cuisine:'Mediterranean',cookingLimit:60})
 await waitFor(()=>expect(screen.getByText(/Shared hearth · synced/)).toBeTruthy())
 expect(server.preferences).toMatchObject({cuisine:'Mediterranean',cookingLimit:60})
},10000)
