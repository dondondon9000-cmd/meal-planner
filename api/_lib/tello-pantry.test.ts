import {test,expect} from 'vitest'
import {authorized,draftAction,publicItem,snapshotPreview} from './tello-pantry'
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
