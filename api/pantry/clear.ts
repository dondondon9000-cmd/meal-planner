import {neon} from '@neondatabase/serverless'
import type {VercelRequest,VercelResponse} from '@vercel/node'
import {noStore,requireDirectKitchenSession,requireSameOrigin} from '../_lib/auth.js'
import {clearPreview,pinnedClearPlan,readClearClaim,type ClearScope} from '../_lib/kitchen-clear.js'
import {requireLimitedKitchenPassword} from '../_lib/kitchen-stepup.js'
import {validatePantryReadSnapshot} from '../_lib/tello-pantry.js'
import {digest} from '../_lib/tello-legacy-proof.js'
// This private app endpoint is deliberately NOT in Tello's tool catalog.
// Tello can only navigate to the native review; actual clear requires a
// same-origin, authenticated confirmation of a fresh signed preview.
export default async function handler(req:VercelRequest,res:VercelResponse){
 noStore(res);if(!requireDirectKitchenSession(req,res))return
 if(!['GET','POST'].includes(req.method||''))return res.status(405).json({error:'Method not allowed'})
 if(req.method==='POST'&&!requireSameOrigin(req,res))return
 if(!process.env.DATABASE_URL||!process.env.SESSION_SECRET)return res.status(503).json({error:'Kitchen clear unavailable'})
 if(req.method==='GET'&&(Object.keys(req.query).some(k=>k!=='scope')||!['all_inventory','placed_only'].includes(String(req.query.scope))))return res.status(400).json({error:'Choose which groceries to remove'})
 if(req.method==='POST'&&(!req.body||Object.keys(req.body).some(k=>!['token','confirmation','scope','previewId','password'].includes(k))||req.body.confirmation!=='CLEAR KITCHEN'||typeof req.body.token!=='string'||req.body.token.length>1500))return res.status(400).json({error:'Fresh explicit confirmation required'})
 let reviewedId:string|undefined
 if(req.method==='POST'){try{const claim=readClearClaim(req.body.token,process.env.SESSION_SECRET!);if(req.body.previewId!==claim.id||req.body.scope!==claim.scope)throw Error();reviewedId=claim.id}catch{return res.status(400).json({error:'Fresh matching review required'})}if(!await requireLimitedKitchenPassword(req,res))return}
 try{
  const sql=neon(process.env.DATABASE_URL),read=async()=>{const rows=await sql`SELECT h.state->'pantry' AS pantry,h.revision AS household_revision,d.entries,d.revision AS draft_revision,d.clear_epoch FROM household_app_state h JOIN household_pantry_draft d USING(household_key) WHERE h.household_key='primary'`;if(rows.length!==1)throw Error('Complete inventory unavailable');const r=rows[0];const epoch=Number(r.clear_epoch);if(r.clear_epoch==null||!Number.isSafeInteger(epoch)||epoch<0)throw Error('Clear epoch unavailable');return {...validatePantryReadSnapshot({pantry:r.pantry,entries:r.entries,revision:Number(r.draft_revision),householdRevision:Number(r.household_revision)}),clearEpoch:epoch}};
  const s=await read()
  if(req.method==='GET')return res.status(200).json(clearPreview(s,req.query.scope as ClearScope,process.env.SESSION_SECRET))
  const prior=async()=>{const b=await sql`SELECT id FROM household_kitchen_clear_backup WHERE household_key='primary' AND id=${reviewedId!}`;return b.length===1}
  const reject=async()=>await prior()?res.status(409).json({error:'This review was already applied. Reload Hearth and inspect the backup before retrying.',backupId:reviewedId,alreadyApplied:true,verified:false}):res.status(409).json({error:'Inventory changed or review expired. Nothing was removed by this attempt.',backupId:reviewedId,verified:false})
  let plan;try{plan=pinnedClearPlan(s,req.body.token,process.env.SESSION_SECRET)}catch{return await reject()}
  // Do not initialize or seed either live table. The dedicated backup table
  // must already exist. Backup insertion, clearing and receipt are atomic.
  const rows=await sql`WITH locked AS MATERIALIZED (SELECT household_key,entries FROM household_pantry_draft WHERE household_key='primary' AND revision=${plan.revision} AND entries=${JSON.stringify(s.entries)}::jsonb FOR UPDATE),
   locked_household AS MATERIALIZED (SELECT h.household_key,h.state->'pantry' AS pantry FROM household_app_state h JOIN locked d USING(household_key) WHERE h.revision=${plan.householdRevision} AND h.state->'pantry'=${JSON.stringify(s.pantry)}::jsonb FOR UPDATE OF h),
   permitted AS MATERIALIZED (SELECT household_key,pantry FROM locked_household WHERE clock_timestamp()<to_timestamp(${plan.expires}::double precision/1000)),
   backed AS (INSERT INTO household_kitchen_clear_backup (id,household_key,pantry,entries,household_revision,draft_revision,scope,source_digest,result_digest,removed_count,removed_locations) SELECT ${plan.id},p.household_key,p.pantry,d.entries,${plan.householdRevision},${plan.revision},${plan.scope},${plan.digest},${plan.resultDigest},${plan.count},${JSON.stringify(plan.locations)}::jsonb FROM permitted p JOIN locked d USING(household_key) RETURNING household_key,id,pantry,entries),
   cleared AS (UPDATE household_app_state SET state=jsonb_set(state,'{pantry}',${JSON.stringify(plan.pantry)}::jsonb),revision=revision+1,updated_at=now() WHERE household_key='primary' AND EXISTS(SELECT 1 FROM backed) RETURNING state->'pantry' AS pantry,revision),
   retained AS (UPDATE household_pantry_draft SET entries=${JSON.stringify(plan.entries)}::jsonb,revision=revision+1,clear_epoch=clear_epoch+1 WHERE household_key='primary' AND EXISTS(SELECT 1 FROM cleared) RETURNING entries,revision,clear_epoch)
   SELECT backed.id AS backup_id,backed.pantry AS backup_pantry,backed.entries AS backup_entries,cleared.pantry,cleared.revision AS household_revision,retained.entries,retained.revision AS draft_revision,retained.clear_epoch FROM backed CROSS JOIN cleared CROSS JOIN retained`
  if(rows.length!==1)return await reject()
  const r=rows[0];if(r.backup_id!==plan.id||digest(r.backup_pantry)!==digest(s.pantry)||digest(r.backup_entries)!==digest(s.entries)||Number(r.household_revision)!==plan.householdRevision+1||Number(r.draft_revision)!==plan.revision+1||Number(r.clear_epoch)!==s.clearEpoch+1||digest(r.pantry)!==digest(plan.pantry)||digest(r.entries)!==digest(plan.entries))return res.status(502).json({error:'Outcome uncertain; inspect inventory and backup before retrying.',verified:false,backupId:plan.id})
  const observed=await read();if(observed.revision!==plan.revision+1||observed.householdRevision!==plan.householdRevision+1||observed.clearEpoch!==s.clearEpoch+1||digest(observed.pantry)!==digest(plan.pantry)||digest(observed.entries)!==digest(plan.entries))return res.status(502).json({error:'Result changed before verification; inspect Hearth before retrying.',verified:false,backupId:plan.id})
  return res.status(200).json({verified:true,removed:plan.count,backupId:plan.id,scope:plan.scope,revision:observed.revision,householdRevision:observed.householdRevision})
 }catch{return res.status(503).json({error:'Clear unavailable or outcome uncertain. Check inventory and backup; do not retry blindly.',verified:false,backupId:reviewedId})}
}
