// @vitest-environment jsdom
import {afterEach,beforeEach,expect,test,vi} from 'vitest'
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import App from './App'
beforeEach(()=>{localStorage.clear();window.scrollTo=vi.fn();window.matchMedia=vi.fn().mockReturnValue({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()});vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({persistence:'local'}),{status:200})))})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
test('pantry UI preserves scanned/manual intake on reload and supports bulk location assignment',async()=>{
 const a=render(<App/>);await waitFor(()=>expect(screen.getByText(/Demo hearth/)).toBeTruthy());fireEvent.click(screen.getByRole('button',{name:'Pantry'}))
 const input=screen.getByPlaceholderText(/Try: rice/);fireEvent.change(input,{target:{value:'Test apples, Test carrots'}});fireEvent.keyDown(input,{key:'Enter'})
 expect(screen.getByRole('heading',{name:'Unassigned location list'})).toBeTruthy()
 expect(screen.getByRole('checkbox',{name:/Test apples/i})).toBeTruthy();expect(screen.getByRole('checkbox',{name:/Test carrots/i})).toBeTruthy()
 a.unmount()
 render(<App/>);await waitFor(()=>expect(screen.getByText(/Demo hearth/)).toBeTruthy());fireEvent.click(screen.getByRole('button',{name:'Pantry'}))
 fireEvent.click(screen.getByRole('checkbox',{name:/Test apples/i}));fireEvent.click(screen.getByRole('checkbox',{name:/Test carrots/i}));fireEvent.change(screen.getByLabelText('Move selected to'),{target:{value:'Fridge Shelf 3'}});fireEvent.click(screen.getByRole('button',{name:'Put away 2 selected'}))
 const group=screen.getAllByRole('button',{name:/Fridge/}).find(b=>b.classList.contains('pantry-group-title'))!;fireEvent.click(group);expect(screen.getAllByDisplayValue(/Test apples/i).length).toBeGreaterThan(0)
 expect(screen.queryByRole('checkbox',{name:/Test carrots/i})).toBeNull()
 fireEvent.click(screen.getByRole('button',{name:'Confirm snapshot'}))
 await waitFor(()=>expect(screen.getByText('Pantry snapshot confirmed')).toBeTruthy())
 const pantry=JSON.parse(localStorage.getItem('hh-pantry')||'[]')
 expect(pantry.filter((x:any)=>/test (apples|carrots)/i.test(x.name)).map((x:any)=>x.location)).toEqual(['Fridge Shelf 3','Fridge Shelf 3'])
})
