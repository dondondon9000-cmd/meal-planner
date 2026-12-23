import {expect,test,describe} from 'vitest'
import {applyDraft,bulkPutAway,conflictingIds,draftPatch,finalizeDraft,isDraftEntries,removeAcknowledged,same} from './pantry-draft'
import type {PantryItem} from './model'
const item=(id:string,name:string,confirmed=false):PantryItem=>({id,name,amount:1,unit:'each',confirmed})
const eggs=item('eggs','Eggs'),milk=item('milk','Milk'),rice=item('rice','Rice',true)
describe('durable put-away draft',()=>{
 test('scan changes are independent of confirmed inventory',()=>{const before=[rice],after=[rice,eggs,milk];const patch=draftPatch(before,after);expect(Object.keys(patch)).toEqual(['eggs','milk']);expect(applyDraft(before,JSON.parse(JSON.stringify(patch)))).toEqual(after)})
 test('bulk shelf move marks exact items confirmed, preserves others and rejects missing IDs',()=>{const moved=bulkPutAway([rice,eggs,milk],['eggs','milk'],'Fridge Shelf 1');expect(moved[0]).toEqual(rice);expect(moved.slice(1).every(i=>i.location==='Fridge Shelf 1'&&i.confirmed)).toBe(true);expect(()=>bulkPutAway([rice,eggs],['eggs','missing'],'Fridge Shelf 1')).toThrow()})
 test('confirmation preserves unchecked new scans and removes only unchecked prior inventory',()=>{const f=finalizeDraft([rice],[{...rice,confirmed:false},{...eggs,confirmed:true,location:'Fridge Shelf 1'},milk]);expect(f.pantry.map(i=>i.id)).toEqual(['eggs']);expect(f.remaining).toEqual({milk})})
 test('cross-device edits to separate items rebase; same item conflict stops',()=>{expect(conflictingIds({milk},{},{eggs})).toEqual([]);expect(conflictingIds({eggs:{...eggs,location:'Fridge Shelf 1'}},{},{eggs:{...eggs,location:'Fridge Shelf 2'}})).toEqual(['eggs']);expect(conflictingIds({eggs:null},{},{eggs})).toEqual(['eggs'])})
 test('newer local edit during save is not discarded',()=>{expect(removeAcknowledged({eggs:{...eggs,note:'new'},milk},{eggs,milk})).toEqual({eggs:{...eggs,note:'new'}})})
 test('JSONB property ordering does not create spurious conflicts',()=>{expect(same({id:'x',name:'Milk'},{name:'Milk',id:'x'})).toBe(true);expect(same(undefined,null)).toBe(false)})
 test('invalid item identifiers and dates rejected',()=>{expect(isDraftEntries({eggs})).toBe(true);expect(isDraftEntries({eggs:{...eggs,expiresAt:'2026-02-30'}})).toBe(false);expect(isDraftEntries(JSON.parse('{"__proto__":null}'))).toBe(false)})
})
