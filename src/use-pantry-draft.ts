import {householdFetch} from './tello-session'
import { useEffect, useRef, useState } from 'react'
import type { PantryItem } from './model'
import {applyDraft,draftPatch,emptyDraft,conflictingIds,removeAcknowledged,finalizeDraft,isDraftEntries,type DraftEntries,type DraftSnapshot} from './pantry-draft'
const key='hh-pantry-draft-v1'
type Journal={remote:DraftSnapshot;pending:DraftEntries;conflicts?:string[];resetConflict?:boolean}
function load():Journal {try{const x=JSON.parse(localStorage.getItem(key)||'null');if(x&&isDraftEntries(x.remote?.entries)&&Number.isSafeInteger(x.remote.revision)&&isDraftEntries(x.pending))return x}catch{}return {remote:emptyDraft,pending:{}}}
async function request(method='GET',body?:unknown){const r=await householdFetch('/api/pantry/draft',{method,credentials:'same-origin',cache:'no-store',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});const data=await r.json();return {ok:r.ok,status:r.status,data}}
export function usePantryDraft(pantry:PantryItem[],shared:boolean){
 const [journal,setJournal]=useState(load),ref=useRef(journal),pantryRef=useRef(pantry);pantryRef.current=pantry
 const [status,setStatus]=useState(journal.conflicts?.length?(journal.resetConflict?'Kitchen was cleared or restored on another device. Review your unsynced edits before deciding whether to keep them.':'Another device edited the same items. Your changes are saved locally.'):'Saved on this device'),[conflicts,setConflicts]=useState<string[]>(journal.conflicts||[])
 const conflictRef=useRef<string[]>(journal.conflicts||[]),running=useRef(false),retry=useRef<()=>void>(()=>{}),sharedRef=useRef(shared);sharedRef.current=shared
 const persist=(value:Journal)=>{ref.current=value;let ok=true;try{localStorage.setItem(key,JSON.stringify(value))}catch{ok=false;setStatus('Device storage unavailable; do not refresh until synced.')}setJournal(value);return ok}
 const visible=()=>applyDraft(pantryRef.current,{...ref.current.remote.entries,...ref.current.pending})
 const sync=async()=>{
  if(!sharedRef.current||running.current||conflictRef.current.length)return false
  running.current=true
  try{
   const latest=await request();if(!latest.ok)throw Error('Shared queue unavailable')
   const old=ref.current;const freshEpoch=latest.data.clearEpoch??0;if(!Number.isSafeInteger(freshEpoch)||freshEpoch<0)throw Error('Invalid clear epoch');const resetConflict=freshEpoch!==(old.remote.clearEpoch??0)&&Object.keys(old.pending).length>0;const clashes=resetConflict?Object.keys(old.pending):conflictingIds(latest.data.entries,old.remote.entries,old.pending)
   if(clashes.length){conflictRef.current=clashes;setConflicts(clashes);persist({...old,remote:latest.data,conflicts:clashes,resetConflict});setStatus(resetConflict?'Kitchen was cleared or restored on another device. Review your unsynced edits before deciding whether to keep them.':'Another device edited the same items. Your changes are saved locally.');return false}
   persist({...old,remote:latest.data})
   const sent={...ref.current.pending}
   if(Object.keys(sent).length){const result=await request('PATCH',{revision:ref.current.remote.revision,clearEpoch:ref.current.remote.clearEpoch??0,changes:sent});if(result.status===409){setStatus('Another device changed the queue. Retrying safely…');return false}if(!result.ok)throw Error('Shared queue unavailable');const now=ref.current;persist({remote:result.data,pending:removeAcknowledged(now.pending,sent)})}
   setStatus(Object.keys(ref.current.pending).length?'Saved on device · syncing…':'Saved · synced across devices');return !Object.keys(ref.current.pending).length
  }catch{setStatus('Saved on device · waiting to sync');return false}finally{running.current=false}
 }
 retry.current=()=>{void sync()}
 useEffect(()=>{if(!shared)return;retry.current();const timer=window.setInterval(()=>retry.current(),2500);const resume=()=>retry.current();window.addEventListener('online',resume);return()=>{window.clearInterval(timer);window.removeEventListener('online',resume)}},[shared])
 const setDraft=(updater:PantryItem[]|((prev:PantryItem[])=>PantryItem[]))=>{
  const previous=visible(),next=typeof updater==='function'?updater(previous):updater,patch=draftPatch(previous,next)
  if(!Object.keys(patch).length)return
  const stored=persist({...ref.current,pending:{...ref.current.pending,...patch}})
  if(stored&&!conflictRef.current.length)setStatus(shared?'Saved on device · syncing…':'Saved on this device')
  retry.current()
 }
 const resolve=(keepLocal:boolean)=>{const current=ref.current;const pending=keepLocal?current.pending:Object.fromEntries(Object.entries(current.pending).filter(([id])=>!conflictRef.current.includes(id)));conflictRef.current=[];setConflicts([]);persist({...current,pending,conflicts:[],resetConflict:false});retry.current()}
 const confirm=async(householdRevision:number)=>{
  if(!sharedRef.current){if(ref.current.remote.revision>0)throw Error('Reconnect to confirm the shared pantry. Your waiting list is saved.');const f=finalizeDraft(pantryRef.current,visible());persist({remote:emptyDraft,pending:f.remaining});return {local:true as const,pantry:f.pantry}}
  if(!await sync())throw Error('Still syncing. Try Confirm snapshot again; your edits are safe.')
  running.current=true
  try{const result=await request('POST',{action:'confirm',revision:ref.current.remote.revision,clearEpoch:ref.current.remote.clearEpoch??0,householdRevision});if(!result.ok)throw Error(result.data.error||'Unable to confirm');persist({remote:result.data.draft,pending:ref.current.pending});setStatus('Saved · synced across devices');return {local:false as const,state:result.data.state,revision:result.data.revision}}finally{running.current=false}
 }
 const refresh=async(expected?:number)=>{
  if(running.current||conflictRef.current.length||Object.keys(ref.current.pending).length)return false
  const ok=await sync()
  return ok&&(!expected||ref.current.remote.revision>=expected)
 }
 const isSynced=()=>sharedRef.current&&!running.current&&!conflictRef.current.length&&!Object.keys(ref.current.pending).length
 return {refresh,isSynced,draft:applyDraft(pantry,{...journal.remote.entries,...journal.pending}),setDraft,status,conflicts,resolve,confirm}
}
