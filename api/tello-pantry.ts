import { neon } from '@neondatabase/serverless'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { noStore } from './_lib/auth.js'
import { readState } from './_lib/db.js'
import { applyDraft, allowedLocations, isDraftEntries, type DraftEntries } from '../src/pantry-draft.js'
import type { PantryItem } from '../src/model.js'
import { recipeRead,recipeSave } from './_lib/tello-recipe.js'
import { authorized, draftAction, publicItem } from './_lib/tello-pantry.js'
// Private server-to-server endpoint. The credential grants only these narrowly scoped
// pantry functions; no account session, household member data, purchases or other tools.
export default async function handler(req:VercelRequest,res:VercelResponse){
 noStore(res)
 if(!authorized(req.headers.authorization,process.env.TELLO_PANTRY_SERVICE_KEY??''))return res.status(401).json({error:'Unauthorized'})
 if(!['GET','POST'].includes(req.method||''))return res.status(405).json({error:'Method not allowed'})
 try{
  if(!process.env.DATABASE_URL)return res.status(503).json({error:'Pantry unavailable'})
  const sql=neon(process.env.DATABASE_URL)
  if(req.method==='GET'&&req.query.op==='status')return res.status(200).json({connected:true,scope:['pending','inventory_search','location_list','draft_bulk_putaway','draft_expiry','recipe_search','recipe_library','recipe_matches','recipe_save']})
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
   if(req.query.op==='locations')return res.status(200).json({locations:allowedLocations})
   const q=typeof req.query.q==='string'?req.query.q.trim().toLowerCase().slice(0,120):''
   if(req.query.op!=='pending'&&req.query.op!=='inventory')return res.status(400).json({error:'Unknown read operation'})
   const found=items.filter(i=>(req.query.op!=='pending'||!i.confirmed)&&(!q||i.name.toLowerCase().includes(q)))
   return res.status(200).json({revision,items:found.slice(0,50).map(publicItem),total:found.length,truncated:found.length>50})
  }
  if(Buffer.byteLength(JSON.stringify(req.body||{}))>10000)return res.status(413).json({error:'Invalid action size'})
  if(req.body?.revision!==revision)return res.status(409).json({error:'Waiting list changed; refresh and confirm again'})
  let action;try{action=draftAction(items,req.body)}catch(e){return res.status(400).json({error:e instanceof Error?e.message:'Invalid action'})}
  const merged={...entries,...action.changes};if(!isDraftEntries(merged))return res.status(400).json({error:'Invalid draft'})
  // Protect both draft and official household revisions: a snapshot changed since the read must not be clobbered.
  const rows=await sql`UPDATE household_pantry_draft SET entries=${JSON.stringify(merged)}::jsonb,revision=revision+1 WHERE household_key='primary' AND revision=${revision} AND EXISTS(SELECT 1 FROM household_app_state WHERE household_key='primary' AND revision=${household.revision}) RETURNING entries,revision`
  if(!rows.length)return res.status(409).json({error:'Waiting list changed; refresh and confirm again'})
  const verified=applyDraft(household.state.pantry as PantryItem[],rows[0].entries).filter(i=>action.items.some(x=>x.id===i.id)).map(publicItem)
  return res.status(200).json({ok:true,verified:true,revision:Number(rows[0].revision),items:verified,scope:'waiting list only; official pantry snapshot unchanged'})
 }catch{return res.status(503).json({error:'Pantry connection unavailable'})}
}
