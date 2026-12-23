import {test,expect} from 'vitest'
import {readTelloNavigation,TELLO_ORIGIN} from './tello-bridge'
test('only the exact parent can request allowlisted navigation and revision refresh',()=>{
 const parent={} as Window, good={type:'tello-grocery-navigate',id:1,room:'pantry',draftRevision:12}
 expect(readTelloNavigation({origin:TELLO_ORIGIN,source:parent,data:good},parent)).toEqual(good)
 for(const data of [{...good,room:'household'},{...good,action:'delete'},{...good,draftRevision:-1},{...good,id:'1'}])expect(readTelloNavigation({origin:TELLO_ORIGIN,source:parent,data},parent)).toBeNull()
 expect(readTelloNavigation({origin:'https://untrusted.example',source:parent,data:good},parent)).toBeNull()
 expect(readTelloNavigation({origin:TELLO_ORIGIN,source:{} as Window,data:good},parent)).toBeNull()
})
