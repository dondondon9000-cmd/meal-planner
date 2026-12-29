// @vitest-environment jsdom
import {act,renderHook,waitFor} from '@testing-library/react'
import {beforeEach,afterEach,expect,test,vi} from 'vitest'
import {usePantryDraft} from './use-pantry-draft'
import type {PantryItem} from './model'
const item:PantryItem={id:'new-milk',name:'Milk',amount:1,unit:'gal',confirmed:false}
beforeEach(()=>localStorage.clear());afterEach(()=>vi.unstubAllGlobals())
test('scan survives immediate refresh without pressing Confirm snapshot',()=>{const a=renderHook(()=>usePantryDraft([],false));act(()=>a.result.current.setDraft([item]));a.unmount();const b=renderHook(()=>usePantryDraft([],false));expect(b.result.current.draft).toEqual([item]);b.unmount()})
test('interrupted sync keeps scan locally, next device session syncs with server',async()=>{vi.stubGlobal('fetch',vi.fn().mockRejectedValue(Error('offline')));const a=renderHook(()=>usePantryDraft([],true));act(()=>a.result.current.setDraft([item]));await waitFor(()=>expect(a.result.current.status).toContain('waiting to sync'));a.unmount();let server={entries:{},revision:1};vi.stubGlobal('fetch',vi.fn(async(_,opt)=>{if(opt.method==='PATCH'){server={entries:JSON.parse(opt.body).changes,revision:2}}return new Response(JSON.stringify(server),{status:200})}));const b=renderHook(()=>usePantryDraft([],true));await waitFor(()=>expect(b.result.current.status).toContain('synced across devices'));expect(b.result.current.draft).toEqual([item]);expect(server.entries).toEqual({'new-milk':item});b.unmount();localStorage.clear();const c=renderHook(()=>usePantryDraft([],true));await waitFor(()=>expect(c.result.current.draft).toEqual([item]));c.unmount()})
test('conflicting same-item edits remain visible and unsent across refresh until owner chooses',async()=>{
 const original={...item,location:'Fridge Shelf 1'},other={...item,location:'Fridge Shelf 2'},mine={...item,location:'Fridge Shelf 3'}
 localStorage.setItem('hh-pantry-draft-v1',JSON.stringify({remote:{entries:{'new-milk':original},revision:1},pending:{'new-milk':mine}}))
 let server={entries:{'new-milk':other},revision:2},writes=0
 vi.stubGlobal('fetch',vi.fn(async(_,opt)=>{if(opt.method==='PATCH'){writes++;server={entries:JSON.parse(opt.body).changes,revision:3}}return new Response(JSON.stringify(server),{status:200})}))
 const a=renderHook(()=>usePantryDraft([],true));await waitFor(()=>expect(a.result.current.conflicts).toEqual(['new-milk']));expect(a.result.current.draft[0].location).toBe('Fridge Shelf 3');expect(writes).toBe(0);a.unmount()
 const b=renderHook(()=>usePantryDraft([],true));expect(b.result.current.conflicts).toEqual(['new-milk']);expect(writes).toBe(0);act(()=>b.result.current.resolve(true));await waitFor(()=>expect(b.result.current.status).toContain('synced across devices'));expect(writes).toBe(1);expect(server.entries['new-milk'].location).toBe('Fridge Shelf 3');b.unmount()
})
test('different item edits from two devices are merged without losing either',async()=>{
 const eggs={id:'eggs',name:'Eggs',amount:12,unit:'each',confirmed:false}
 localStorage.setItem('hh-pantry-draft-v1',JSON.stringify({remote:{entries:{},revision:1},pending:{'new-milk':item}}))
 let server={entries:{eggs} as Record<string,PantryItem>,revision:2},writes=0
 vi.stubGlobal('fetch',vi.fn(async(_,opt)=>{if(opt.method==='PATCH'){writes++;const body=JSON.parse(opt.body);expect(body.revision).toBe(server.revision);server={entries:{...server.entries,...body.changes},revision:3}}return new Response(JSON.stringify(server),{status:200})}))
 const a=renderHook(()=>usePantryDraft([],true));await waitFor(()=>expect(a.result.current.status).toContain('synced across devices'));expect(writes).toBe(1);expect(a.result.current.draft.map(x=>x.id).sort()).toEqual(['eggs','new-milk']);a.unmount()
})
test('offline local item from before clear cannot silently return after reconnect; owner can discard it',async()=>{
 localStorage.setItem('hh-pantry-draft-v1',JSON.stringify({remote:{entries:{},revision:7,clearEpoch:0},pending:{'new-milk':item}}))
 let server={entries:{},revision:8,clearEpoch:1},writes=0
 vi.stubGlobal('fetch',vi.fn(async(_,opt)=>{if(opt.method==='PATCH'){writes++;throw Error('stale write attempted')}return Response.json(server)}))
 const a=renderHook(()=>usePantryDraft([],true));await waitFor(()=>expect(a.result.current.conflicts).toEqual(['new-milk']));expect(a.result.current.status).toContain('cleared or restored');expect(writes).toBe(0);a.unmount()
 const b=renderHook(()=>usePantryDraft([],true));expect(b.result.current.status).toContain('cleared or restored');expect(writes).toBe(0);act(()=>b.result.current.resolve(false));await waitFor(()=>expect(b.result.current.status).toContain('synced across devices'));expect(b.result.current.draft).toEqual([]);expect(writes).toBe(0);b.unmount()
})
test('explicit owner choice to keep old device edits uses the new clear epoch',async()=>{
 localStorage.setItem('hh-pantry-draft-v1',JSON.stringify({remote:{entries:{},revision:7},pending:{'new-milk':item}}))
 let server={entries:{},revision:9,clearEpoch:2},writes=0
 vi.stubGlobal('fetch',vi.fn(async(_,opt)=>{if(opt.method==='PATCH'){const body=JSON.parse(opt.body);expect(body.clearEpoch).toBe(2);expect(body.revision).toBe(9);writes++;server={entries:body.changes,revision:10,clearEpoch:2}}return Response.json(server)}))
 const a=renderHook(()=>usePantryDraft([],true));await waitFor(()=>expect(a.result.current.conflicts).toEqual(['new-milk']));expect(writes).toBe(0);act(()=>a.result.current.resolve(true));await waitFor(()=>expect(a.result.current.status).toContain('synced across devices'));expect(writes).toBe(1);a.unmount()
})
