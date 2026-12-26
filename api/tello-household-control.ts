import { neon } from '@neondatabase/serverless'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { noStore } from './_lib/auth.js'
import { authorized } from './_lib/tello-pantry.js'
import { previewControl,commitControl,controlOps,same,type Snapshot,type State } from './_lib/tello-household-control.js'

// Dedicated server credential. Browser grants, read-only key and cookies cannot
// commit. The trusted Tello server must request owner confirmation before
// forwarding the exact signed preview as approval. Proof alone is not identity.
async function load():Promise<Snapshot>{
 const sql=neon(process.env.DATABASE_URL||'')
 const r=await sql`SELECT revision,jsonb_build_object('manualItems',state->'manualItems','recipes',state->'recipes','slots',state->'slots','pantry',state->'pantry','preferences',state->'preferences','groceryChecks',state->'groceryChecks','storeOverrides',state->'storeOverrides') AS state FROM household_app_state WHERE household_key='primary'`
 if(r.length!==1)throw Error('Saved household unavailable')
 return {revision:Number(r[0].revision),state:r[0].state}
}
async function write(updates:State,rev:number):Promise<Snapshot|null>{
 const sql=neon(process.env.DATABASE_URL||'')
 const r=await sql`UPDATE household_app_state SET state=state || ${JSON.stringify(updates)}::jsonb, revision=revision+1,updated_at=now() WHERE household_key='primary' AND revision=${rev} RETURNING revision,state`
 return r.length===1?{revision:Number(r[0].revision),state:r[0].state}:null
}
export function createHouseholdControlHandler(read=load,save=write,key=()=>process.env.TELLO_HOUSEHOLD_CONTROL_KEY||''){
 return async function handler(req:VercelRequest,res:VercelResponse){
  noStore(res)
  if(!authorized(req.headers.authorization,key()))return res.status(401).json({error:'Unauthorized'})
  if(req.method==='GET'&&req.query.op==='capabilities')return res.status(200).json({operations:controlOps,confirmationRequired:true,proofLifetimeSeconds:600})
  if(req.method!=='POST')return res.status(405).json({error:'Method not allowed'})
  const b=req.body
  if(!b||typeof b!=='object'||Array.isArray(b)||Buffer.byteLength(JSON.stringify(b))>110000||
     (b.phase!=='preview'&&b.phase!=='commit')||Object.keys(b).some(k=>!(b.phase==='preview'?['phase','action']:['phase','action','approval']).includes(k)))return res.status(400).json({error:'Invalid control request'})
  let current
  try{current=await read()}catch{return res.status(503).json({error:'Saved household unavailable'})}
  if(b.phase==='preview'){try{return res.status(200).json(previewControl(current,b.action,key()))}catch(e){return res.status(400).json({error:e instanceof Error?e.message:'Invalid preview'})}}
  let plan
  try{plan=commitControl(current,b.action,b.approval,key())}catch(e){return res.status(409).json({error:e instanceof Error?e.message:'Approval no longer valid'})}
  let saved
  try{saved=await save(plan.updates,current.revision)}catch{return res.status(503).json({error:'Write outcome not verified; do not retry blindly',verified:false})}
  if(!saved)return res.status(409).json({error:'Saved household changed; preview again',verified:false})
  const verified=saved.revision===current.revision+1&&Object.entries(plan.updates).every(([field,val])=>same(saved!.state[field as keyof State],val))
  return res.status(verified?200:502).json({ok:verified,verified,revision:saved.revision,...verified?{changes:plan.changes}:{error:'Write outcome not verified; review saved app before retry'}})
 }
}
export default createHouseholdControlHandler()
