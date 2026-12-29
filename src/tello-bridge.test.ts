import {test,expect} from 'vitest'
import {readTelloNavigation,TELLO_ORIGIN,telloManualView,telloNavigationResult} from './tello-bridge'
test('only the exact parent can request allowlisted navigation and revision refresh',()=>{
 const parent={} as Window, good={type:'tello-grocery-navigate',id:1,room:'pantry',draftRevision:12}
 expect(readTelloNavigation({origin:TELLO_ORIGIN,source:parent,data:good},parent)).toEqual(good)
 for(const data of [{...good,room:'unrecognized'},{...good,id:0},{...good,action:'delete'},{...good,draftRevision:-1},{...good,id:'1'}])expect(readTelloNavigation({origin:TELLO_ORIGIN,source:parent,data},parent)).toBeNull()
 expect(readTelloNavigation({origin:'https://untrusted.example',source:parent,data:good},parent)).toBeNull()
 expect(readTelloNavigation({origin:TELLO_ORIGIN,source:{} as Window,data:good},parent)).toBeNull()
})

test('six app rooms are allowed and manual receipts contain only authenticated current tab metadata',()=>{const parent={} as Window;for(const room of ['hearth','pantry','recipes','shopping','household','insights'])expect(readTelloNavigation({origin:TELLO_ORIGIN,source:parent,data:{type:'tello-grocery-navigate',id:8,room}},parent)).not.toBeNull();const request={type:'tello-grocery-navigate' as const,id:8,room:'pantry' as const};expect(telloManualView(request,'insights',true)).toEqual({type:'tello-grocery-view',id:8,room:'insights',authenticated:true});expect(telloManualView(request,'household',false)).toBeNull();expect(telloManualView(null,'household',true)).toBeNull();expect(telloManualView(request,'pantry',true)).toBeNull()})

test('manual room transitions use true event source and retain original revision expectations',()=>{
 const request={type:'tello-grocery-navigate' as const,id:8,room:'pantry' as const,draftRevision:12,householdRevision:24}
 expect(telloManualView(request,'insights',true,'pantry')).toMatchObject({id:8,room:'insights'})
 expect(telloManualView(request,'pantry',true,'insights')).toMatchObject({id:8,room:'pantry'})
 expect(telloManualView(request,'pantry',true,'pantry')).toBeNull()
 expect(request).toMatchObject({room:'pantry',draftRevision:12,householdRevision:24})
})
test('stale, duplicate and manually superseded commands receive false correlated results',()=>{
 const a={type:'tello-grocery-navigate' as const,id:8,room:'pantry' as const,draftRevision:12,householdRevision:24}
 const b={...a,id:9,room:'insights' as const}
 expect(telloNavigationResult(a,b,'insights',true,true,true)).toEqual({type:'tello-grocery-result',id:8,room:'pantry',ok:false,synced:false,stale:true,revisionSync:{draftRevision:12,householdRevision:24,verified:true}})
 expect(telloNavigationResult(a,a,'pantry',true,false,true)).toMatchObject({id:8,room:'pantry',ok:false,stale:true,synced:false})
 expect(telloNavigationResult(a,a,'pantry',true,false,false,false)).not.toHaveProperty('revisionSync')
 expect(telloNavigationResult(a,a,'pantry',false,true,true)).toMatchObject({ok:false,locked:true,synced:false})
 expect(telloNavigationResult(b,b,'insights',true,true,false)).toMatchObject({ok:true,synced:false})
 expect(telloNavigationResult(b,b,'insights',true,true,true)).toMatchObject({ok:true,synced:true})
})
test('exact saved item focus requires authenticated pantry navigation with a verified revision',()=>{
 const parent={} as Window;const good={type:'tello-grocery-navigate',id:70,room:'pantry',householdRevision:100,focusItemId:'tello-onion-abc'}
 expect(readTelloNavigation({origin:TELLO_ORIGIN,source:parent,data:good},parent)).toEqual(good)
 for(const data of [{...good,room:'recipes'},{...good,householdRevision:undefined},{...good,focusItemId:'<html>'},{...good,focusItemId:'x'.repeat(121)}])expect(readTelloNavigation({origin:TELLO_ORIGIN,source:parent,data},parent)).toBeNull()
})

test('waiting-list section navigation is read-only and cannot combine focus or mutation metadata',()=>{
 const parent={} as Window, good={type:'tello-grocery-navigate',id:71,room:'pantry',focusSection:'needs_location'}
 expect(readTelloNavigation({origin:TELLO_ORIGIN,source:parent,data:good},parent)).toEqual(good)
 for(const data of [{...good,room:'recipes'},{...good,focusSection:'arbitrary'},{...good,focusItemId:'onion',householdRevision:100},{...good,draftRevision:1},{...good,action:'delete'}])expect(readTelloNavigation({origin:TELLO_ORIGIN,source:parent,data},parent)).toBeNull()
})
test('clear-kitchen navigation opens a review only and cannot carry a write or revision',()=>{const parent={} as Window,good={type:'tello-grocery-navigate',id:72,room:'pantry',focusSection:'clear_kitchen'};expect(readTelloNavigation({origin:TELLO_ORIGIN,source:parent,data:good},parent)).toEqual(good);for(const bad of [{...good,room:'shopping'},{...good,confirmation:'CLEAR KITCHEN'},{...good,householdRevision:100}])expect(readTelloNavigation({origin:TELLO_ORIGIN,source:parent,data:bad},parent)).toBeNull()})
