import { neon } from '@neondatabase/serverless'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { noStore, requireSameOrigin, requireSession } from '../_lib/auth.js'
import { ensureStateTable, readState } from '../_lib/db.js'
import { applyDraft, finalizeDraft, isDraftEntries, type DraftEntries } from '../../src/pantry-draft.js'
import type { PantryItem } from '../../src/model.js'
const validRevision=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=1
export default async function handler(req:VercelRequest,res:VercelResponse){
 noStore(res);if(!requireSession(req,res))return
 if(!['GET','PATCH','POST'].includes(req.method||''))return res.status(405).json({error:'Method not allowed'})
 if(req.method!=='GET'&&!requireSameOrigin(req,res))return
 try{
  if(!process.env.DATABASE_URL)return res.status(503).json({error:'Shared draft unavailable'})
  const sql=neon(process.env.DATABASE_URL)
  await sql`CREATE TABLE IF NOT EXISTS household_pantry_draft (household_key text PRIMARY KEY, entries jsonb NOT NULL DEFAULT '{}'::jsonb, revision bigint NOT NULL DEFAULT 1, clear_epoch bigint NOT NULL DEFAULT 0)`
  await sql`INSERT INTO household_pantry_draft(household_key) VALUES ('primary') ON CONFLICT DO NOTHING`
  const read=async()=>{const [r]=await sql`SELECT entries,revision,clear_epoch FROM household_pantry_draft WHERE household_key='primary'`;return {entries:r.entries as DraftEntries,revision:Number(r.revision),clearEpoch:Number(r.clear_epoch)}}
  if(req.method==='GET')return res.status(200).json(await read())
  if(Buffer.byteLength(JSON.stringify(req.body||{}))>500000)return res.status(413).json({error:'Draft too large'})
  if(!validRevision(req.body?.revision))return res.status(400).json({error:'Expected draft revision required'})
  if(req.method==='PATCH'){
   const changes=req.body.changes
   if(!isDraftEntries(changes)||Object.keys(changes).length===0)return res.status(400).json({error:'Invalid draft changes'})
   const current=await read()
   if(current.revision!==req.body.revision||(req.body.clearEpoch??0)!==current.clearEpoch)return res.status(409).json(current)
   const entries={...current.entries,...changes}
   if(!isDraftEntries(entries))return res.status(400).json({error:'Draft too large or invalid'})
   const rows=await sql`UPDATE household_pantry_draft SET entries=${JSON.stringify(entries)}::jsonb,revision=revision+1 WHERE household_key='primary' AND revision=${current.revision} AND clear_epoch=${current.clearEpoch} RETURNING entries,revision,clear_epoch`
   return rows.length?res.status(200).json({entries:rows[0].entries,revision:Number(rows[0].revision),clearEpoch:Number(rows[0].clear_epoch)}):res.status(409).json(await read())
  }
  if(req.body?.action!=='confirm'||!validRevision(req.body?.householdRevision))return res.status(400).json({error:'Invalid confirmation'})
  await ensureStateTable()
  const [current,household]=await Promise.all([read(),readState()])
  if(current.revision!==req.body.revision||(req.body.clearEpoch??0)!==current.clearEpoch||household.revision!==req.body.householdRevision)return res.status(409).json({error:'Another device changed the household. Review and retry.'})
  const pantry=household.state.pantry as PantryItem[],combined=applyDraft(pantry,current.entries),finished=finalizeDraft(pantry,combined)
  // One database statement: lock the expected draft, update only the pantry field of the expected household state,
  // then clear consumed draft edits only if the household update succeeded. Unchecked new groceries stay waiting.
  const rows=await sql`WITH locked AS MATERIALIZED (SELECT household_key FROM household_pantry_draft WHERE household_key='primary' AND revision=${current.revision} AND clear_epoch=${current.clearEpoch} FOR UPDATE),
  updated AS (UPDATE household_app_state SET state=jsonb_set(state,'{pantry}',${JSON.stringify(finished.pantry)}::jsonb),revision=revision+1,updated_at=now() WHERE household_key='primary' AND revision=${household.revision} AND EXISTS(SELECT 1 FROM locked) RETURNING state,revision),
  cleared AS (UPDATE household_pantry_draft SET entries=${JSON.stringify(finished.remaining)}::jsonb,revision=revision+1 WHERE household_key='primary' AND EXISTS(SELECT 1 FROM updated) RETURNING entries,revision,clear_epoch)
  SELECT updated.state,updated.revision AS household_revision,cleared.entries,cleared.revision AS draft_revision,cleared.clear_epoch FROM updated CROSS JOIN cleared`
  if(!rows.length)return res.status(409).json({error:'Another device changed the household. Review and retry.'})
  return res.status(200).json({state:rows[0].state,revision:Number(rows[0].household_revision),draft:{entries:rows[0].entries,revision:Number(rows[0].draft_revision),clearEpoch:Number(rows[0].clear_epoch)}})
 }catch{return res.status(503).json({error:'Shared draft unavailable. Local changes are retained.'})}
}
