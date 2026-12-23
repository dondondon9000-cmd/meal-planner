import { neon } from '@neondatabase/serverless'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { noStore } from './_lib/auth.js'
import { readState } from './_lib/db.js'
import { applyDraft, allowedLocations, isDraftEntries, type DraftEntries } from '../src/pantry-draft.js'
import type { PantryItem } from '../src/model.js'
import { recipeRead,recipeSave } from './_lib/tello-recipe.js'
import { authorized, draftAction, publicItem, snapshotPreview, inventoryRead } from './_lib/tello-pantry.js'
// Private server-to-server endpoint. The credential grants only these narrowly scoped
// pantry functions; no account session, household member data, purchases or other tools.
export default async function handler(req:VercelRequest,res:VercelResponse){
 noStore(res)
 if(!authorized(req.headers.authorization,process.env.TELLO_PANTRY_SERVICE_KEY??''))return res.status(401).json({error:'Unauthorized'})
 if(!['GET','POST'].includes(req.method||''))return res.status(405).json({error:'Method not allowed'})
 try{
  if(!process.env.DATABASE_URL)return res.status(503).json({error:'Pantry unavailable'})
  const sql=neon(process.env.DATABASE_URL)
  if(req.method==='GET'&&req.query.op==='status')return res.status(200).json({connected:true,scope:['pending','inventory_search','location_list','draft_bulk_putaway','draft_expiry','recipe_search','recipe_library','recipe_matches','recipe_save','draft_add','draft_remove','snapshot_preview','snapshot_confirm']})
  if(req.method==='GET'&&typeof req.query.op==='string'&&['recipe_search','recipe_library','recipe_matches'].includes(req.query.op)){
   const q=typeof req.query.q==='string'?req.query.q.trim().slice(0,80):''
   try{return res.status(200).json(await recipeRead(req.query.op,q))}catch{return res.status(502).json({error:'Recipe source or library unavailable'})}
  }
  if(req.method==='POST'&&req.body?.op==='save_recipe'){
   if(Buffer.byteLength(JSON.stringify(req.body))>2000)return res.status(413).json({error:'Invalid recipe action size'})
   try{return res.status(200).json(await recipeSave(req.body))}catch(e){return res.status(409).json({error:e instanceof Error?e.message:'Recipe was not verified'})}
  }
  await sql`CREATE TABLE IF NOT EXISTS household_pantry_draft (household_key text PRIMARY KEY,entries jsonb NOT NULL DEFAULT '{}'::jsonb,revision bigint NOT NULL DEFAULT 1)`
  await sql`INSERT INTO household_pantry_draft(household_key) VALUES ('primary') ON CONFLICT DO NOTHING`
  const [[draft],household]=await Promise.all([sql`SELECT entries,revision FROM household_pantry_draft WHERE household_key='primary'`,readState()])
  const revision=Number(draft.revision),entries=draft.entries as DraftEntries
  const items=applyDraft(household.state.pantry as PantryItem[],entries)
  if(req.method==='GET'){
   if(req.query.op==='snapshot'){
    const {added,removed,changed,remaining,total}=snapshotPreview(household.state.pantry as PantryItem[],items)
    return res.status(200).json({revision,householdRevision:household.revision,added:added.slice(0,50),removed:removed.slice(0,50),changed:changed.slice(0,50),remaining,total,truncated:added.length>50||removed.length>50||changed.length>50})
   }
   if(req.query.op==='locations')return res.status(200).json({locations:allowedLocations})
   const q=typeof req.query.q==='string'?req.query.q.trim().toLowerCase().slice(0,120):''
   if(req.query.op!=='pending'&&req.query.op!=='inventory')return res.status(400).json({error:'Unknown read operation'})
   const location=typeof req.query.location==='string'?req.query.location.trim().toLowerCase().slice(0,60):''
   const requested=typeof req.query.limit==='string'?Number(req.query.limit):50
   const limit=Number.isSafeInteger(requested)&&requested>=1&&requested<=200?requested:50
   return res.status(200).json({revision,householdRevision:household.revision,...inventoryRead(items,req.query.op,q,location,limit)})
  }
  if(Buffer.byteLength(JSON.stringify(req.body||{}))>10000)return res.status(413).json({error:'Invalid action size'})
  if(req.body?.revision!==revision)return res.status(409).json({error:'Waiting list changed; refresh and confirm again'})
  if(['add_pending','remove_item','confirm_snapshot'].includes(req.body?.op)&&req.body?.householdRevision!==household.revision)return res.status(409).json({error:'Household changed; refresh and confirm again'})
  if(req.body?.op==='confirm_snapshot'){
   if(Object.keys(req.body).some(k=>!['op','revision','householdRevision'].includes(k)))return res.status(400).json({error:'Invalid snapshot request'})
   const {finished,added,removed,changed}=snapshotPreview(household.state.pantry as PantryItem[],items)
   if(added.length>50||removed.length>50||changed.length>50)return res.status(400).json({error:'Review large snapshot in the grocery app'})
   const rows=await sql`WITH locked AS (SELECT household_key FROM household_pantry_draft WHERE household_key='primary' AND revision=${revision} FOR UPDATE),
   updated AS (UPDATE household_app_state SET state=jsonb_set(state,'{pantry}',${JSON.stringify(finished.pantry)}::jsonb),revision=revision+1,updated_at=now() WHERE household_key='primary' AND revision=${household.revision} AND EXISTS(SELECT 1 FROM locked) RETURNING revision,state),
   cleared AS (UPDATE household_pantry_draft SET entries=${JSON.stringify(finished.remaining)}::jsonb,revision=revision+1 WHERE household_key='primary' AND EXISTS(SELECT 1 FROM updated) RETURNING entries,revision)
   SELECT updated.state,updated.revision AS household_revision,cleared.entries,cleared.revision AS draft_revision FROM updated CROSS JOIN cleared`
   if(!rows.length)return res.status(409).json({error:'Household changed; refresh and confirm again'})
   return res.status(200).json({ok:true,verified:true,scope:'official pantry snapshot',revision:Number(rows[0].draft_revision),householdRevision:Number(rows[0].household_revision),total:rows[0].state.pantry.length,remaining:Object.keys(rows[0].entries).length})
  }
  let action;try{action=draftAction(items,req.body)}catch(e){return res.status(400).json({error:e instanceof Error?e.message:'Invalid action'})}
  const merged={...entries,...action.changes};if(!isDraftEntries(merged))return res.status(400).json({error:'Invalid draft'})
  // Protect both draft and official household revisions: a snapshot changed since the read must not be clobbered.
  const rows=await sql`UPDATE household_pantry_draft SET entries=${JSON.stringify(merged)}::jsonb,revision=revision+1 WHERE household_key='primary' AND revision=${revision} AND EXISTS(SELECT 1 FROM household_app_state WHERE household_key='primary' AND revision=${household.revision}) RETURNING entries,revision`
  if(!rows.length)return res.status(409).json({error:'Waiting list changed; refresh and confirm again'})
  const verified=applyDraft(household.state.pantry as PantryItem[],rows[0].entries).filter(i=>action.items.some(x=>x.id===i.id)).map(publicItem)
  if(req.body.op==='remove_item'){
   const remaining=applyDraft(household.state.pantry as PantryItem[],rows[0].entries)
   const removedIds=req.body.ids.filter((id:string)=>!remaining.some(i=>i.id===id))
   return res.status(200).json({ok:true,verified:removedIds.length===req.body.ids.length,revision:Number(rows[0].revision),removedIds,scope:'waiting list only; official pantry snapshot unchanged'})
  }
  return res.status(200).json({ok:true,verified:true,revision:Number(rows[0].revision),items:verified,scope:'waiting list only; official pantry snapshot unchanged'})
 }catch{return res.status(503).json({error:'Pantry connection unavailable'})}
}
