import type {Room} from './model'
export const TELLO_ORIGIN='https://donny-tello-particle-interface.coolravioli16.chatgpt.site'
export const embeddedTello=()=>window.parent!==window && new URLSearchParams(window.location.search).get('tello')==='1'
export const telloRooms:Room[]=['hearth','pantry','recipes','shopping','household','insights']
export type Navigation={type:'tello-grocery-navigate';id:number;room:Room;draftRevision?:number;householdRevision?:number;focusItemId?:string;focusSection?:'needs_location'|'clear_kitchen'}
export function readTelloNavigation(event:Pick<MessageEvent,'origin'|'source'|'data'>,parent:Window):Navigation|null{
 if(event.origin!==TELLO_ORIGIN||event.source!==parent)return null
 const x=event.data;if(!x||x.type!=='tello-grocery-navigate'||!Number.isSafeInteger(x.id)||x.id<1||!telloRooms.includes(x.room))return null
 for(const k of ['draftRevision','householdRevision'])if(x[k]!==undefined&&(!Number.isSafeInteger(x[k])||x[k]<1))return null
 if(x.focusItemId!==undefined&&(x.room!=='pantry'||typeof x.focusItemId!=='string'||!(/^[a-zA-Z0-9_-]{1,120}$/).test(x.focusItemId)||!Number.isSafeInteger(x.householdRevision)))return null
 if(x.focusSection!==undefined&&(!['needs_location','clear_kitchen'].includes(x.focusSection)||x.room!=='pantry'||x.focusItemId!==undefined||x.draftRevision!==undefined||x.householdRevision!==undefined))return null
 if(Object.keys(x).some(k=>!['type','id','room','draftRevision','householdRevision','focusItemId','focusSection'].includes(k)))return null
 return x
}

// Only emit an ephemeral view acknowledgement for the current authenticated
// parent request. Do not include any household fields or records.
export function telloManualView(request:Navigation|null,room:Room,authenticated:boolean,previousRoom:Room|undefined=request?.room) {
 if(!request||!authenticated||!telloRooms.includes(room)||previousRoom===room)return null
 return {type:'tello-grocery-view' as const,id:request.id,room,authenticated:true as const}
}

// Each valid navigation receives a correlated result, including requests
// superseded by a manual click or a newer command. Keep revision expectations
// on the immutable original request, not on mutable room selection.
export function telloNavigationResult(request:Navigation,latest:Navigation|null,room:Room,authenticated:boolean,unchanged:boolean,synced:boolean,attempted=true){
 const ok=authenticated&&unchanged&&latest?.id===request.id&&room===request.room
 const expected={...(request.draftRevision!==undefined?{draftRevision:request.draftRevision}:{}),...(request.householdRevision!==undefined?{householdRevision:request.householdRevision}:{})}
 return {type:'tello-grocery-result' as const,id:request.id,room:request.room,ok,synced:ok&&synced,...(!authenticated?{locked:true}:!ok?{stale:true}:{}),...(attempted&&Object.keys(expected).length?{revisionSync:{...expected,verified:authenticated&&synced}}:{})}
}
