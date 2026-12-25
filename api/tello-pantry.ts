import { neon } from '@neondatabase/serverless'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { noStore } from './_lib/auth.js'
import { ensureStateTable } from './_lib/db.js'
import { applyDraft, allowedLocations, isDraftEntries } from '../src/pantry-draft.js'
import { recipeRead,recipeSave } from './_lib/tello-recipe.js'
import { authorized, draftAction, publicItem, snapshotPreview, parseInventoryQuery, validatePantryReadSnapshot, projectInventoryRead, matchesPantryRevisions } from './_lib/tello-pantry.js'
// Private server-to-server endpoint. The credential grants only these narrowly scoped
// pantry functions; no account session, household member data, purchases or other tools.
export default async function handler(req:VercelRequest,res:VercelResponse){
 noStore(res)
 if(!authorized(req.headers.authorization,process.env.TELLO_PANTRY_SERVICE_KEY??''))return res.status(401).json({error:'Unauthorized'})
 if(!['GET','POST'].includes(req.method||''))return res.status(405).json({error:'Method not allowed'})
 try{
  if(!process.env.DATABASE_URL)return res.status(503).json({error:'Pantry unavailable'})
  const sql=neon(process.env.DATABASE_URL)
  if(req.method==='GET'&&req.query.op==='status')return res.status(200).json({connected:true,inventoryReadScopes:['saved','draft','waiting'],inventoryDefaultScope:'draft',scope:['pending','inventory_search','location_list','draft_bulk_putaway','draft_expiry','recipe_search','recipe_library','recipe_matches','recipe_save','draft_add','draft_remove','snapshot_preview','snapshot_confirm']})
  if(req.method==='GET'&&typeof req.query.op==='string'&&['recipe_search','recipe_library','recipe_matches'].includes(req.query.op)){
   const q=typeof req.query.q==='string'?req.query.q.trim().slice(0,80):''
   try{return res.status(200).json(await recipeRead(req.query.op,q))}catch{return res.status(502).json({error:'Recipe source or library unavailable'})}
  }
  if(req.method==='POST'&&req.body?.op==='save_recipe'){
   if(Buffer.byteLength(JSON.stringify(req.body))>2000)return res.status(413).json({error:'Invalid recipe action size'})
   try{return res.status(200).json(await recipeSave(req.body))}catch(e){return res.status(409).json({error:e instanceof Error?e.message:'Recipe was not verified'})}
  }
  // One statement normally binds both revisions; saved reads may fall back
  // when the optional draft table has not yet been initialized.
  const readPantrySource=async(savedOnly=false)=>{
   let rows
   try {
    rows=await sql`SELECT h.state->'pantry' AS pantry,h.revision AS household_revision,
       d.entries AS entries,d.revision AS draft_revision
     FROM household_app_state h LEFT JOIN household_pantry_draft d USING (household_key)
     WHERE h.household_key='primary'`
   }catch(e){
    if(!savedOnly||(e as {code?:string})?.code!=='42P01')throw e
    rows=await sql`SELECT h.state->'pantry' AS pantry,h.revision AS household_revision
     FROM household_app_state h WHERE h.household_key='primary'`
   }
   if(rows.length!==1)throw Error('Missing pantry source')
   return {pantry:rows[0].pantry,entries:rows[0].entries,
     revision:rows[0].draft_revision==null?null:Number(rows[0].draft_revision),householdRevision:Number(rows[0].household_revision)}
  }
  const readPantry=async()=>validatePantryReadSnapshot(await readPantrySource())
  if(req.method==='GET'){
   if(req.query.op==='locations')return res.status(200).json({locations:allowedLocations})
   if(req.query.op==='snapshot'){
    const {pantry,entries,revision,householdRevision}=await readPantry()
    const {added,removed,changed,remaining,total}=snapshotPreview(pantry,applyDraft(pantry,entries))
    return res.status(200).json({revision,draftRevision:revision,householdRevision,added:added.slice(0,50),removed:removed.slice(0,50),changed:changed.slice(0,50),remaining,total,truncated:added.length>50||removed.length>50||changed.length>50})
   }
   let query
   try{query=parseInventoryQuery(req.query)}catch(e){return res.status(400).json({error:e instanceof Error?e.message:'Invalid inventory read'})}
   // Inventory reads intentionally never create tables or household rows,
   // and never seed missing source data. Older callers retain draft scope
   // when they omit scope, while exact official reads opt into saved.
   return res.status(200).json(projectInventoryRead(await readPantrySource(query.scope==='saved'),query))
  }
  if(Buffer.byteLength(JSON.stringify(req.body||{}))>10000)return res.status(413).json({error:'Invalid action size'})
  // Preserve the existing write initialization behavior for old clients.
  // This code is unreachable from all inventory/snapshot GET paths.
  await ensureStateTable()
  await sql`CREATE TABLE IF NOT EXISTS household_pantry_draft (household_key text PRIMARY KEY,entries jsonb NOT NULL DEFAULT '{}'::jsonb,revision bigint NOT NULL DEFAULT 1)`
  await sql`INSERT INTO household_pantry_draft(household_key) VALUES ('primary') ON CONFLICT DO NOTHING`
  const {pantry,entries,revision,householdRevision}=await readPantry()
  const items=applyDraft(pantry,entries)
  if(!matchesPantryRevisions(req.body,revision,householdRevision))return res.status(409).json({error:'Household or waiting list changed; refresh and confirm again'})
  if(req.body?.op==='confirm_snapshot'){
   if(Object.keys(req.body).some(k=>!['op','revision','householdRevision'].includes(k)))return res.status(400).json({error:'Invalid snapshot request'})
   const {finished,added,removed,changed}=snapshotPreview(pantry,items)
   if(added.length>50||removed.length>50||changed.length>50)return res.status(400).json({error:'Review large snapshot in the grocery app'})
   const rows=await sql`WITH locked AS (SELECT household_key FROM household_pantry_draft WHERE household_key='primary' AND revision=${revision} FOR UPDATE),
   updated AS (UPDATE household_app_state SET state=jsonb_set(state,'{pantry}',${JSON.stringify(finished.pantry)}::jsonb),revision=revision+1,updated_at=now() WHERE household_key='primary' AND revision=${householdRevision} AND EXISTS(SELECT 1 FROM locked) RETURNING revision,state),
   cleared AS (UPDATE household_pantry_draft SET entries=${JSON.stringify(finished.remaining)}::jsonb,revision=revision+1 WHERE household_key='primary' AND EXISTS(SELECT 1 FROM updated) RETURNING entries,revision)
   SELECT updated.state,updated.revision AS household_revision,cleared.entries,cleared.revision AS draft_revision FROM updated CROSS JOIN cleared`
   if(!rows.length)return res.status(409).json({error:'Household changed; refresh and confirm again'})
   return res.status(200).json({ok:true,verified:true,scope:'official pantry snapshot',revision:Number(rows[0].draft_revision),draftRevision:Number(rows[0].draft_revision),householdRevision:Number(rows[0].household_revision),total:rows[0].state.pantry.length,remaining:Object.keys(rows[0].entries).length})
  }
  let action;try{action=draftAction(items,req.body)}catch(e){return res.status(400).json({error:e instanceof Error?e.message:'Invalid action'})}
  const merged={...entries,...action.changes};if(!isDraftEntries(merged))return res.status(400).json({error:'Invalid draft'})
  // Protect both draft and official household revisions: a snapshot changed since the read must not be clobbered.
  const rows=await sql`UPDATE household_pantry_draft SET entries=${JSON.stringify(merged)}::jsonb,revision=revision+1 WHERE household_key='primary' AND revision=${revision} AND EXISTS(SELECT 1 FROM household_app_state WHERE household_key='primary' AND revision=${householdRevision}) RETURNING entries,revision`
  if(!rows.length)return res.status(409).json({error:'Waiting list changed; refresh and confirm again'})
  const verified=applyDraft(pantry,rows[0].entries).filter(i=>action.items.some(x=>x.id===i.id)).map(publicItem)
  if(req.body.op==='remove_item'){
   const remaining=applyDraft(pantry,rows[0].entries)
   const removedIds=req.body.ids.filter((id:string)=>!remaining.some(i=>i.id===id))
   return res.status(200).json({ok:true,verified:removedIds.length===req.body.ids.length,revision:Number(rows[0].revision),draftRevision:Number(rows[0].revision),householdRevision,removedIds,scope:'waiting list only; official pantry snapshot unchanged'})
  }
  return res.status(200).json({ok:true,verified:true,revision:Number(rows[0].revision),draftRevision:Number(rows[0].revision),householdRevision,items:verified,scope:'waiting list only; official pantry snapshot unchanged'})
 }catch{return res.status(503).json({error:'Pantry connection unavailable'})}
}
