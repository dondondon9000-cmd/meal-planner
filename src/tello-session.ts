import { embeddedTello, TELLO_ORIGIN } from './tello-bridge'
let grant: {token:string;expiresAt:number}|null=null
export function clearTelloGrant(){grant=null}
export function hasTelloGrant(){return !!grant&&grant.expiresAt>Date.now()}
export function acceptTelloGrant(event:Pick<MessageEvent,'origin'|'source'|'data'>, parent:Window, nonce:string){
 if(event.origin!==TELLO_ORIGIN||event.source!==parent)return false
 const d=event.data
 if(!d||d.type!=='tello-grocery-auth-grant'||d.nonce!==nonce||typeof d.token!=='string'||!(/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(d.token))||!Number.isSafeInteger(d.expiresAt)||d.expiresAt<=Date.now()||d.expiresAt>Date.now()+310000)return false
 grant={token:d.token,expiresAt:d.expiresAt};return true
}
// Only same-origin app API URLs receive the short-lived grant. Never put it in
// local storage, URL, cookie, chat history or provider request.
export function householdFetch(input:string,init:RequestInit={}){
 if(embeddedTello()&&input.startsWith('/api/')&&!input.startsWith('//')){
  const headers=new Headers(init.headers);if(hasTelloGrant())headers.set('Authorization','TelloEmbed '+grant!.token)
  return fetch(input,{...init,headers,credentials:'omit',cache:'no-store',redirect:'error'})
 }
 return fetch(input,init)
}
