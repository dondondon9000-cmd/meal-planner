import type {Room} from './model'
export const TELLO_ORIGIN='https://donny-tello-particle-interface.coolravioli16.chatgpt.site'
export const embeddedTello=()=>window.parent!==window && new URLSearchParams(window.location.search).get('tello')==='1'
export const telloRooms:Room[]=['hearth','pantry','recipes','shopping']
export type Navigation={type:'tello-grocery-navigate';id:number;room:Room;draftRevision?:number;householdRevision?:number}
export function readTelloNavigation(event:Pick<MessageEvent,'origin'|'source'|'data'>,parent:Window):Navigation|null{
 if(event.origin!==TELLO_ORIGIN||event.source!==parent)return null
 const x=event.data;if(!x||x.type!=='tello-grocery-navigate'||!Number.isSafeInteger(x.id)||!telloRooms.includes(x.room))return null
 for(const k of ['draftRevision','householdRevision'])if(x[k]!==undefined&&(!Number.isSafeInteger(x[k])||x[k]<1))return null
 if(Object.keys(x).some(k=>!['type','id','room','draftRevision','householdRevision'].includes(k)))return null
 return x
}
