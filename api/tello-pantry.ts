import { neon } from '@neondatabase/serverless'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { noStore } from './_lib/auth.js'
import { verifyLegacyProof,digest } from './_lib/tello-legacy-proof.js'
import { applyDraft, allowedLocations, isDraftEntries } from '../src/pantry-draft.js'
import { recipeRead,recipeSave,recipePreview } from './_lib/tello-recipe.js'
import { authorized, draftAction, publicItem, snapshotPreview, parseInventoryQuery, validatePantryReadSnapshot, projectInventoryRead, matchesPantryRevisions, scopedPutaway, scopedIntake, scopedQuantity, scopedBatch } from './_lib/tello-pantry.js'
// Private server-to-server endpoint. The credential grants only these narrowly scoped
// pantry functions; no account session, household member data, purchases or other tools.
export default async function handler(req:VercelRequest,res:VercelResponse){
 noStore(res)
 if(!authorized(req.headers.authorization,process.env.TELLO_PANTRY_SERVICE_KEY??''))return res.status(401).json({error:'Unauthorized'})
 if(!['GET','POST'].includes(req.method||''))return res.status(405).json({error:'Method not allowed'})
 // Private legacy writes require a distinct owner-confirmation proof before
 // any database access, including initialization. Manual native UI uses
 // separate authenticated endpoints and does not enter this service route.
 let proofExpiry=0
 if(req.method==='POST'){
  if(Buffer.byteLength(JSON.stringify(req.body||{}))>10000)return res.status(413).json({error:'Invalid action size'})
  if(!verifyLegacyProof(req.body,req.headers['x-tello-confirmation-proof'],process.env.TELLO_LEGACY_CONFIRMATION_KEY??''))return res.status(403).json({error:'Exact owner confirmation proof required'})
  proofExpiry=Number(String(req.headers['x-tello-confirmation-proof']).split('.')[1])
 }
 try{
  if(!process.env.DATABASE_URL)return res.status(503).json({error:'Pantry unavailable'})
  const sql=neon(process.env.DATABASE_URL)
  if(req.method==='GET'&&req.query.op==='status')return res.status(200).json({connected:true,inventoryReadScopes:['saved','draft','waiting','needs_location'],inventoryDefaultScope:'draft',scope:['pending','inventory_search','location_list','draft_bulk_putaway','putaway_save','intake_save','quantity_save','batch_save','draft_expiry','recipe_search','recipe_library','recipe_matches','recipe_save','draft_add','draft_remove','snapshot_preview','snapshot_confirm']})
  if(req.method==='GET'&&req.query.op==='recipe_preview'){
   if(typeof req.query.q!=='string'||Object.keys(req.query).some(k=>!['op','q'].includes(k)))return res.status(400).json({error:'Exact source ID required'})
   try{return res.status(200).json(await recipePreview(req.query.q))}catch{return res.status(409).json({error:'Exact recipe preview unavailable or already saved'})}
  }
  if(req.method==='GET'&&typeof req.query.op==='string'&&['recipe_search','recipe_library','recipe_matches'].includes(req.query.op)){
   const q=typeof req.query.q==='string'?req.query.q.trim().slice(0,80):''
   try{return res.status(200).json(await recipeRead(req.query.op,q))}catch{return res.status(502).json({error:'Recipe source or library unavailable'})}
  }
  if(req.method==='POST'&&req.body?.op==='save_recipe'){
   if(Buffer.byteLength(JSON.stringify(req.body))>2000)return res.status(413).json({error:'Invalid recipe action size'})
   try{return res.status(200).json(await recipeSave(req.body,proofExpiry))}catch(e){return res.status(409).json({error:e instanceof Error?e.message:'Recipe was not verified'})}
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
    const {added,removed,changed,changedBefore,hiddenChange,remaining,total}=snapshotPreview(pantry,applyDraft(pantry,entries))
    return res.status(200).json({revision,draftRevision:revision,householdRevision,added:added.slice(0,50),removed:removed.slice(0,50),changed:changed.slice(0,50),changedBefore:changedBefore.slice(0,50),hiddenChange,remaining,total,truncated:added.length>50||removed.length>50||changed.length>50})
   }
   let query
   try{query=parseInventoryQuery(req.query)}catch(e){return res.status(400).json({error:e instanceof Error?e.message:'Invalid inventory read'})}
   // Inventory reads intentionally never create tables or household rows,
   // and never seed missing source data. Older callers retain draft scope
   // when they omit scope, while exact official reads opt into saved.
   return res.status(200).json(projectInventoryRead(await readPantrySource(query.scope==='saved'),query))
  }
  if(Buffer.byteLength(JSON.stringify(req.body||{}))>10000)return res.status(413).json({error:'Invalid action size'})
  // Both revisions and existing data must be available; never seed a household through a confirmed action.
  const {pantry,entries,revision,householdRevision}=await readPantry()
  if(Date.now()>=proofExpiry)return res.status(403).json({error:'Owner confirmation expired before write'})
  const items=applyDraft(pantry,entries)
  if(!matchesPantryRevisions(req.body,revision,householdRevision))return res.status(409).json({error:'Household or waiting list changed; refresh and confirm again'})
  if(req.body?.op==='confirm_snapshot'){
   if(Object.keys(req.body).some(k=>!['op','revision','householdRevision'].includes(k)))return res.status(400).json({error:'Invalid snapshot request'})
   const {finished,added,removed,changed,hiddenChange}=snapshotPreview(pantry,items)
   if(hiddenChange||added.length>50||removed.length>50||changed.length>50)return res.status(400).json({error:'Review large snapshot in the grocery app'})
   const rows=await sql`WITH locked AS MATERIALIZED (SELECT household_key FROM household_pantry_draft WHERE household_key='primary' AND revision=${revision} FOR UPDATE),
   locked_household AS MATERIALIZED (SELECT h.household_key FROM household_app_state h JOIN locked d USING(household_key) WHERE h.revision=${householdRevision} FOR UPDATE OF h),
   permitted AS MATERIALIZED (SELECT household_key FROM locked_household WHERE clock_timestamp()<to_timestamp(${proofExpiry}::double precision/1000)),
   updated AS (UPDATE household_app_state SET state=jsonb_set(state,'{pantry}',${JSON.stringify(finished.pantry)}::jsonb),revision=revision+1,updated_at=now() WHERE household_key='primary' AND EXISTS(SELECT 1 FROM permitted) RETURNING revision,state),
   cleared AS (UPDATE household_pantry_draft SET entries=${JSON.stringify(finished.remaining)}::jsonb,revision=revision+1 WHERE household_key='primary' AND EXISTS(SELECT 1 FROM updated) RETURNING entries,revision)
   SELECT updated.state,updated.revision AS household_revision,cleared.entries,cleared.revision AS draft_revision FROM updated CROSS JOIN cleared`
   if(!rows.length)return res.status(409).json({error:'Household changed; refresh and confirm again'})
   if(Number(rows[0].household_revision)!==householdRevision+1||Number(rows[0].draft_revision)!==revision+1||digest(rows[0].state?.pantry)!==digest(finished.pantry)||digest(rows[0].entries)!==digest(finished.remaining))return res.status(502).json({error:'Snapshot persistence not verified; inspect app before retry',verified:false})
   return res.status(200).json({ok:true,verified:true,scope:'official pantry snapshot',revision:Number(rows[0].draft_revision),draftRevision:Number(rows[0].draft_revision),householdRevision:Number(rows[0].household_revision),total:rows[0].state.pantry.length,remaining:Object.keys(rows[0].entries).length})
  }
  if(['putaway_save','intake_save','quantity_save','batch_save'].includes(req.body?.op)){
   let result;try{result=req.body.op==='batch_save'?scopedBatch(pantry,entries,req.body):req.body.op==='quantity_save'?scopedQuantity(pantry,entries,req.body):req.body.op==='intake_save'?scopedIntake(pantry,entries,req.body):scopedPutaway(pantry,entries,req.body)}catch(e){return res.status(400).json({error:e instanceof Error?e.message:'Invalid scoped pantry action'})}
   const rows=await sql`WITH locked AS MATERIALIZED (SELECT household_key FROM household_pantry_draft WHERE household_key='primary' AND revision=${revision} FOR UPDATE),
    locked_household AS MATERIALIZED (SELECT h.household_key FROM household_app_state h JOIN locked d USING(household_key) WHERE h.revision=${householdRevision} FOR UPDATE OF h),
    permitted AS MATERIALIZED (SELECT household_key FROM locked_household WHERE clock_timestamp()<to_timestamp(${proofExpiry}::double precision/1000)),
    updated AS (UPDATE household_app_state SET state=jsonb_set(state,'{pantry}',${JSON.stringify(result.pantry)}::jsonb),revision=revision+1,updated_at=now() WHERE household_key='primary' AND EXISTS(SELECT 1 FROM permitted) RETURNING revision,state),
    retained AS (UPDATE household_pantry_draft SET entries=${JSON.stringify(result.remaining)}::jsonb,revision=revision+1 WHERE household_key='primary' AND EXISTS(SELECT 1 FROM updated) RETURNING entries,revision)
    SELECT updated.state,updated.revision AS household_revision,retained.entries,retained.revision AS draft_revision FROM updated CROSS JOIN retained`
   if(!rows.length)return res.status(409).json({error:'Household or waiting list changed; refresh and confirm again'})
   if(Number(rows[0].household_revision)!==householdRevision+1||Number(rows[0].draft_revision)!==revision+1||digest(rows[0].state?.pantry)!==digest(result.pantry)||digest(rows[0].entries)!==digest(result.remaining))return res.status(502).json({error:'Exact scoped pantry persistence not verified; inspect app before retry',verified:false})
   return res.status(200).json({ok:true,verified:true,scope:req.body.op==='batch_save'?'scoped grocery batch':req.body.op==='quantity_save'?'scoped quantity correction':req.body.op==='intake_save'?'scoped grocery intake':'official scoped put-away',revision:Number(rows[0].draft_revision),draftRevision:Number(rows[0].draft_revision),householdRevision:Number(rows[0].household_revision),items:result.items})
  }
  let action;try{action=draftAction(items,req.body)}catch(e){return res.status(400).json({error:e instanceof Error?e.message:'Invalid action'})}
  const merged={...entries,...action.changes};if(!isDraftEntries(merged))return res.status(400).json({error:'Invalid draft'})
  // Protect both draft and official household revisions: a snapshot changed since the read must not be clobbered.
  const rows=await sql`WITH locked AS MATERIALIZED (SELECT household_key FROM household_pantry_draft WHERE household_key='primary' AND revision=${revision} FOR UPDATE),
   locked_household AS MATERIALIZED (SELECT h.household_key FROM household_app_state h JOIN locked d USING(household_key) WHERE h.revision=${householdRevision} FOR UPDATE OF h),
   permitted AS MATERIALIZED (SELECT household_key FROM locked_household WHERE clock_timestamp()<to_timestamp(${proofExpiry}::double precision/1000))
   UPDATE household_pantry_draft SET entries=${JSON.stringify(merged)}::jsonb,revision=revision+1 WHERE household_key='primary' AND EXISTS(SELECT 1 FROM permitted) RETURNING entries,revision`
  if(!rows.length)return res.status(409).json({error:'Waiting list changed; refresh and confirm again'})
  if(Number(rows[0].revision)!==revision+1||digest(rows[0].entries)!==digest(merged))return res.status(502).json({error:'Draft persistence not verified; inspect app before retry',verified:false})
  const verified=applyDraft(pantry,rows[0].entries).filter(i=>action.items.some(x=>x.id===i.id)).map(publicItem)
  if(req.body.op==='remove_item'){
   const remaining=applyDraft(pantry,rows[0].entries)
   const removedIds=req.body.ids.filter((id:string)=>!remaining.some(i=>i.id===id))
   return res.status(200).json({ok:true,verified:removedIds.length===req.body.ids.length,revision:Number(rows[0].revision),draftRevision:Number(rows[0].revision),householdRevision,removedIds,scope:'waiting list only; official pantry snapshot unchanged'})
  }
  return res.status(200).json({ok:true,verified:true,revision:Number(rows[0].revision),draftRevision:Number(rows[0].revision),householdRevision,items:verified,scope:'waiting list only; official pantry snapshot unchanged'})
 }catch{return res.status(503).json({error:'Pantry connection unavailable'})}
}
