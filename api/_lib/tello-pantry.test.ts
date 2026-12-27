import {test,expect} from 'vitest'
import {authorized,draftAction,publicItem,snapshotPreview,parseInventoryQuery,projectInventoryRead,matchesPantryRevisions} from './tello-pantry'
const milk={id:'milk',name:'Milk',amount:1,unit:'gal',confirmed:false,note:'private note'}
const eggs={id:'eggs',name:'Eggs',amount:12,unit:'each',confirmed:false}
test('service key is strict and private notes are excluded',()=>{const key='a'.repeat(64);expect(authorized('Bearer '+key,key)).toBe(true);expect(authorized('Bearer '+'b'.repeat(64),key)).toBe(false);expect(authorized(undefined,key)).toBe(false);expect(publicItem(milk)).not.toHaveProperty('note')})
test('batch assigns exact IDs and marks them put away',()=>{const a=draftAction([milk,eggs],{op:'bulk_putaway',ids:['milk','eggs'],location:'Fridge Shelf 1',revision:1});expect(a.items).toHaveLength(2);expect(a.items.every(i=>i.location==='Fridge Shelf 1'&&i.confirmed)).toBe(true);expect(a.changes.milk?.note).toBe('private note')})
test('unknown ID, extra fields, duplicate IDs, invalid location and impossible date cannot write',()=>{for(const a of [{op:'bulk_putaway',ids:['missing'],location:'Fridge Shelf 1',revision:1},{op:'bulk_putaway',ids:['milk','milk'],location:'Fridge Shelf 1',revision:1},{op:'bulk_putaway',ids:['milk'],location:'Moon',revision:1},{op:'bulk_putaway',ids:['milk'],location:'Fridge Shelf 1',revision:1,amount:100},{op:'set_expiry',ids:['milk'],expiresAt:'2026-02-30',revision:1}])expect(()=>draftAction([milk,eggs],a)).toThrow()})
test('add queues a new item without checking it or changing other records',()=>{const a=draftAction([milk],{op:'add_pending',name:'Apples',amount:3,unit:'each',revision:1,householdRevision:2});expect(a.items[0]).toMatchObject({name:'Apples',amount:3,unit:'each',confirmed:false});expect(Object.keys(a.changes)).toHaveLength(1);expect(()=>draftAction([milk],{op:'add_pending',name:'',amount:-1,unit:'each',revision:1})).toThrow()})
test('removal creates an exact draft tombstone and rejects unknown IDs',()=>{expect(draftAction([milk,eggs],{op:'remove_item',ids:['milk'],revision:1,householdRevision:2}).changes).toEqual({milk:null});expect(()=>draftAction([milk],{op:'remove_item',ids:['eggs'],revision:1})).toThrow()})
test('snapshot preview exposes removals and preserves unchecked new items',()=>{const old={...milk,confirmed:true},newChecked={...eggs,confirmed:true};const waiting={...milk,id:'waiting',name:'Fruit'};const r=snapshotPreview([old],[newChecked,waiting]);expect(r.removed.map(i=>i.id)).toEqual(['milk']);expect(r.added.map(i=>i.id)).toEqual(['eggs']);expect(r.finished.remaining).toEqual({waiting});expect(r.finished.pantry).toEqual([newChecked])})
import {inventoryRead} from './tello-pantry'
test('inventory reports all 85 records, pending only its own scope, and exact shelf counts',()=>{
 const items=Array.from({length:85},(_,i)=>({...milk,id:'item-'+i,confirmed:true,location:i<40?'Fridge Shelf 1':'Pantry Shelf 2'}))
 const all=inventoryRead(items,'inventory','','',200)
 expect(all.total).toBe(85);expect(all.items.length).toBe(85);expect(all.byLocation['Fridge Shelf 1']).toBe(40)
 expect(inventoryRead(items,'pending','','',200).total).toBe(0)
 expect(inventoryRead(items,'inventory','','pantry shelf 2',200).total).toBe(45)
 expect(inventoryRead(items,'inventory','','',50).truncated).toBe(true)
})

test('explicit scope selection separates persisted snapshot from unchecked, changed, removed and checked draft records',()=>{
 const pantry=[
  {...milk,confirmed:true,location:'Fridge Shelf 1',expiresAt:'2026-12-28'},
  {...eggs,confirmed:true,location:'Fridge Shelf 2'},
  {id:'bread',name:'Bread',amount:2,unit:'loaf',confirmed:true,location:'Pantry Shelf 1'},
  {id:'peas',name:'Peas',amount:3,unit:'bag',confirmed:true,location:'Deep Freezer 1'},
 ]
 const moved={...pantry[0],amount:2,location:'Fridge Shelf 3',expiresAt:'2026-12-31'}
 const unchecked={...pantry[2],confirmed:false}
 const pending={id:'rice',name:'Rice',amount:4,unit:'lb',confirmed:false}
 const putAway={id:'tomatoes',name:'Tomatoes',amount:5,unit:'can',confirmed:true,location:'Pantry Shelf 2'}
 const snapshot={pantry,entries:{milk:moved,eggs:null,bread:unchecked,rice:pending,tomatoes:putAway},revision:17,householdRevision:46}
 const read=(op='inventory',scope?:string,filters={})=>projectInventoryRead(snapshot,parseInventoryQuery({op,...(scope?{scope}:{}),...filters}))
 const saved=read('inventory','saved'),draft=read('inventory','draft'),waiting=read('pending')
 expect(saved).toMatchObject({scope:'saved',revision:17,draftRevision:17,householdRevision:46,total:4,truncated:false,summary:{confirmed:4,unconfirmed:0}})
 expect(saved.items.map(x=>x.id)).toEqual(['milk','eggs','bread','peas'])
 expect(saved.items[0]).toMatchObject({amount:1,location:'Fridge Shelf 1',expiresAt:'2026-12-28'})
 expect(saved.items[0]).not.toHaveProperty('note')
 expect(draft).toMatchObject({scope:'draft',total:5,summary:{confirmed:3,unconfirmed:2}})
 expect(draft.items.map(x=>x.id)).toEqual(['milk','bread','peas','rice','tomatoes'])
 expect(draft.items[0]).toMatchObject({amount:2,location:'Fridge Shelf 3',expiresAt:'2026-12-31'})
 expect(waiting).toMatchObject({scope:'waiting',total:2,summary:{confirmed:0,unconfirmed:2}})
 expect(waiting.items.map(x=>x.id)).toEqual(['bread','rice'])
 expect(read()).toEqual(draft) // legacy default must not alter proposal selection
 expect(read('inventory','waiting')).toEqual(waiting)
 expect(read('inventory','saved',{location:'refrigerator',limit:'1'})).toMatchObject({total:2,truncated:true,summary:{confirmed:2,unconfirmed:0},byLocation:{'Fridge Shelf 1':1,'Fridge Shelf 2':1}})
 expect(read('inventory','draft',{location:'Fridge'})).toMatchObject({total:1,byLocation:{'Fridge Shelf 3':1}})
 expect(read('pending','waiting',{location:'Unassigned'})).toMatchObject({total:1,items:[expect.objectContaining({id:'rice'})]})
 expect(read('inventory','saved',{q:'tomatoes'}).total).toBe(0)
 expect(read('inventory','draft',{q:'tomatoes'}).total).toBe(1)
 expect(read('inventory','saved',{location:'Freezer'}).total).toBe(1)
 expect(read('inventory','saved',{location:'Cabinets'}).total).toBe(0)
 expect(snapshot.pantry).toEqual(pantry)
})
test('scope filters and malformed source fail closed, never fabricate empty inventory',()=>{
 for(const input of [{op:'pending',scope:'saved'},{op:'pending',scope:'draft'},{op:'inventory',scope:'all'},{op:'inventory',scope:['saved']},{op:'inventory',location:'Moon'},{op:'inventory',location:['Fridge']},{op:'inventory',q:['milk']},{op:'inventory',limit:'201'},{op:'inventory',unexpected:'1'},{op:'delete'}])expect(()=>parseInventoryQuery(input)).toThrow()
 const saved=parseInventoryQuery({op:'inventory',scope:'saved'})
 for(const input of [null,{pantry:[],entries:{}},{pantry:null,entries:{},revision:1,householdRevision:1},{pantry:[milk,milk],entries:{},revision:1,householdRevision:1}])expect(()=>projectInventoryRead(input,saved)).toThrow()
 expect(projectInventoryRead({pantry:[],entries:{},revision:1,householdRevision:2},saved)).toMatchObject({scope:'saved',total:0,truncated:false,summary:{confirmed:0,unconfirmed:0}})
})
test('new putaway and expiration proposals bind household revision and reject legacy draft-only writes',()=>{
 for(const op of ['bulk_putaway','set_expiry']){
  expect(matchesPantryRevisions({op,revision:17,householdRevision:46},17,46)).toBe(true)
  expect(matchesPantryRevisions({op,revision:17,householdRevision:45},17,46)).toBe(false)
  expect(matchesPantryRevisions({op,revision:16,householdRevision:46},17,46)).toBe(false)
  expect(matchesPantryRevisions({op,revision:17},17,46)).toBe(false)
 }
 for(const op of ['add_pending','remove_item','confirm_snapshot']){
  expect(matchesPantryRevisions({op,revision:17,householdRevision:46},17,46)).toBe(true)
  expect(matchesPantryRevisions({op,revision:17},17,46)).toBe(false)
 }
 expect(draftAction([milk,eggs],{op:'bulk_putaway',ids:['milk'],location:'Fridge Shelf 1',revision:17,householdRevision:46}).items[0]).toMatchObject({confirmed:true,location:'Fridge Shelf 1'})
 expect(draftAction([milk,eggs],{op:'set_expiry',ids:['eggs'],expiresAt:'2026-12-30',revision:17,householdRevision:46}).items[0]).toMatchObject({expiresAt:'2026-12-30'})
})

test('valid saved rows survive absent, malformed or revisionless draft; strict views never do',()=>{
 const saved=parseInventoryQuery({op:'inventory',scope:'saved'})
 for(const partial of [{entries:null,revision:null},{entries:{},revision:0},{entries:{milk:{...milk,id:'wrong'}},revision:1},{entries:{milk:{...milk,name:''}},revision:1}]){
  const input={pantry:[milk],householdRevision:2,...partial}
  expect(projectInventoryRead(input,saved)).toMatchObject({scope:'saved',draftAvailable:false,draftRevision:null,revision:null,total:1,householdRevision:2})
  for(const scope of ['draft','waiting'])expect(()=>projectInventoryRead(input,parseInventoryQuery({op:'inventory',scope}))).toThrow()
 }
})

import {scopedPutaway} from './tello-pantry'
test('needs-location combines new waiting and old unassigned once, excludes assigned confirmed rows',()=>{
 const unassigned={id:'old',name:'Old',amount:1,unit:'each',confirmed:true};const waiting={...eggs,id:'new'};const assigned={...milk,confirmed:true,location:'Fridge Shelf 1'};
 const r=projectInventoryRead({pantry:[unassigned,assigned],entries:{new:waiting},revision:7,householdRevision:9},parseInventoryQuery({op:'inventory',scope:'needs_location'}));
 expect(r.items.map(i=>i.id)).toEqual(['old','new']);expect(r.total).toBe(2);
});
test('scoped save writes only selected item location and expiry, retains unrelated drafts and existing hidden changes',()=>{
 const old={id:'old',name:'Old',amount:1,unit:'each',confirmed:true};const other={...eggs,id:'another'};const next={...eggs,id:'new',expiresAt:'2027-01-01'};
 const draft={old:{...old,note:'manual note'},another:other,new:next};
 const a=scopedPutaway([old],draft,{op:'putaway_save',ids:['old'],location:'Pantry Shelf 1',expiresAt:'2027-01-02'});
 expect(a.pantry).toEqual([{...old,location:'Pantry Shelf 1',expiresAt:'2027-01-02'}]);expect(a.remaining).toEqual({...draft,old:{...draft.old,location:'Pantry Shelf 1',expiresAt:'2027-01-02'}});
 expect(()=>scopedPutaway([old],{...draft,old:{...draft.old,amount:2}},{op:'putaway_save',ids:['old'],location:'Pantry Shelf 1'})).toThrow(/conflicting manual/);
 const b=scopedPutaway([old],draft,{op:'putaway_save',ids:['new'],location:'Pantry Shelf 1'});expect(b.pantry).toEqual([old,{...next,confirmed:true,location:'Pantry Shelf 1'}]);expect(b.remaining).toEqual({old:draft.old,another:other});
 expect(()=>scopedPutaway(b.pantry,b.remaining,{op:'putaway_save',ids:['new'],location:'Pantry Shelf 1'})).toThrow();
});

import {scopedIntake} from './tello-pantry'
test('new batch intake saves exact shelf items directly, leaves unknown location unchecked, and preserves unrelated edits',()=>{
 const old={id:'old',name:'Existing milk',amount:1,unit:'gallon',confirmed:true,location:'Fridge Shelf 5'}
 const draft={old:{...old,amount:2}}
 const items=[{name:'Great Value milk',amount:1,unit:'gallon',location:'Fridge Shelf 1',expiresAt:'2026-12-30'},{name:'Great Value butter',amount:4,unit:'stick',location:null,expiresAt:'2026-12-31'}]
 const answer=scopedIntake([old],draft,{op:'intake_save',items})
 expect(answer.pantry).toEqual([old, expect.objectContaining({...items[0],confirmed:true})])
 expect(answer.items).toEqual([expect.objectContaining({...items[0],confirmed:true}),expect.objectContaining({...items[1],confirmed:false})])
 expect(answer.remaining.old).toEqual(draft.old)
 expect(Object.values(answer.remaining)).toContainEqual(expect.objectContaining({name:'Great Value butter',confirmed:false,expiresAt:'2026-12-31'}))
 for(const bad of [{...items[0],expiresAt:'in four days'},{...items[0],location:'fridge'},{...items[0],amount:0},{...items[0],expiresAt:'2026-02-30'}])expect(()=>scopedIntake([old],draft,{op:'intake_save',items:[bad]})).toThrow()
})
