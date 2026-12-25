import { neon } from '@neondatabase/serverless'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { noStore } from './_lib/auth.js'
import { authorized } from './_lib/tello-pantry.js'
import { parseReadQuery, projectState, projectHistory, BadReadQuery, ReadUnavailable, type ReadQuery, type ReadInput } from './_lib/tello-expanded-read.js'
// New independent read-only contract. Never calls readState/ensureStateTable,
// existing mixed pantry mutators, history initializer, or any provider API.
// Server credential is identical to the existing private owner-only pantry
// service route; browser grants and cookies are not accepted here.
async function loadSaved(q:ReadQuery):Promise<ReadInput>{
 if(!process.env.DATABASE_URL)throw new ReadUnavailable('Saved source not configured')
 const sql=neon(process.env.DATABASE_URL)
 if(q.op==='history'||q.op==='insights'){
  // Inclusive date-only boundaries in Central time. Count and page are one
  // SQL snapshot, including the total even when the requested page is empty.
  const cap=q.op==='insights'?5000:q.limit,offset=q.op==='insights'?0:q.offset
  const type=q.type||null,from=q.from||null,through=q.through||null
  const rows=await sql`
   WITH filtered AS (
    SELECT type,occurred_at,payload,id
    FROM history_events WHERE household_key='primary'
     AND (${type}::text IS NULL OR type=${type})
     AND (${from}::date IS NULL OR occurred_at >= (${from}::date::timestamp AT TIME ZONE 'America/Chicago'))
     AND (${through}::date IS NULL OR occurred_at < ((${through}::date + 1)::timestamp AT TIME ZONE 'America/Chicago'))
   ), page AS (
    SELECT type,occurred_at,payload,id FROM filtered ORDER BY occurred_at DESC,id DESC LIMIT ${cap} OFFSET ${offset}
   )
   SELECT (SELECT count(*) FROM filtered) AS total,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('type',type,'occurredAt',occurred_at,'payload',
        jsonb_build_object('title',payload->'title','cuisine',payload->'cuisine','minutes',payload->'minutes','cost',payload->'cost',
          'servings',payload->'servings','diners',payload->'diners','leftover',payload->'leftover','name',payload->'name',
          'category',payload->'category','amount',payload->'amount','unit',payload->'unit','store',payload->'store',
          'source',payload->'source','price',payload->'price','location',payload->'location','zone',payload->'zone'))
       ORDER BY occurred_at DESC,id DESC) FROM page),'[]'::jsonb) AS rows
   `
  if(!rows[0])throw new ReadUnavailable('No saved history result')
  return {history:rows[0].rows,historyTotal:Number(rows[0].total)}
 }
 let rows
 // Fixed per-operation projections; do not SELECT an entire state blob.
 if(q.op==='meal_plan')rows=await sql`SELECT revision,updated_at,state->'slots' AS slots,state->'recipes' AS recipes FROM household_app_state WHERE household_key='primary'`
 else if(q.op==='shopping_list')rows=await sql`SELECT revision,updated_at,state->'slots' AS slots,state->'recipes' AS recipes,state->'pantry' AS pantry,state->'manualItems' AS "manualItems",state->'groceryChecks' AS "groceryChecks",state->'storeOverrides' AS "storeOverrides" FROM household_app_state WHERE household_key='primary'`
 else if(q.op==='recipe_details')rows=await sql`SELECT revision,updated_at,state->'recipes' AS recipes FROM household_app_state WHERE household_key='primary'`
 else if(q.op==='pantry_details'&&q.scope==='saved')rows=await sql`SELECT revision,updated_at,state->'pantry' AS pantry FROM household_app_state WHERE household_key='primary'`
 else if(q.op==='pantry_details'){
  // One snapshot for official inventory + persisted draft. A missing draft
  // table is unavailable (not silently an empty waiting list); an existing
  // table without this household row has no persisted draft entries.
  rows=await sql`SELECT h.revision,h.updated_at,h.state->'pantry' AS pantry,COALESCE(d.entries,'{}'::jsonb) AS draft,COALESCE(d.revision,0) AS draft_revision
    FROM household_app_state h LEFT JOIN household_pantry_draft d ON d.household_key=h.household_key WHERE h.household_key='primary'`
 }else if(q.op==='household_settings')rows=await sql`SELECT revision,updated_at,state->'preferences' AS preferences FROM household_app_state WHERE household_key='primary'`
 else if(q.op==='household_constraints'){
  // No member name/id/initials, profile notes or account identifiers enter the
  // result: only existing food-specific constraints and human/pet kind.
  rows=await sql`SELECT revision,updated_at,CASE WHEN jsonb_typeof(state->'members')='array'
     THEN (SELECT COALESCE(jsonb_agg(jsonb_build_object('kind',m->'kind','allergies',m->'allergies','dislikes',m->'dislikes')),'[]'::jsonb)
            FROM jsonb_array_elements(state->'members') m)
     ELSE NULL END AS members FROM household_app_state WHERE household_key='primary'`
 }else throw new BadReadQuery('Unsupported saved source')
 if(rows.length!==1)throw new ReadUnavailable('No saved household result')
 const r=rows[0]
 return {state:r,revision:Number(r.revision),updatedAt:r.updated_at instanceof Date?r.updated_at.toISOString():typeof r.updated_at==='string'?r.updated_at:null,draft:r.draft,draftRevision:r.draft_revision===undefined?undefined:Number(r.draft_revision)}
}
type Loader=(q:ReadQuery)=>Promise<ReadInput>
export function createExpandedReadHandler(load:Loader=loadSaved,key=()=>process.env.TELLO_PANTRY_SERVICE_KEY??''){
 return async function handler(req:VercelRequest,res:VercelResponse){
  noStore(res)
  if(!authorized(req.headers.authorization,key()))return res.status(401).json({error:'Unauthorized'})
  if(req.method!=='GET')return res.status(405).json({error:'Read-only endpoint; method not allowed'})
  try{
   const q=parseReadQuery(req.query)
   if(q.op==='capabilities')return res.status(200).json(projectState(q,{}))
   const input=await load(q)
   const result=q.op==='history'||q.op==='insights'?projectHistory(q,input):projectState(q,input)
   return res.status(200).json(result)
  }catch(e){
   if(e instanceof BadReadQuery)return res.status(400).json({error:e.message})
   // No low-level DB messages, raw queries, records, keys or URLs disclosed.
   return res.status(503).json({error:'Requested saved data unavailable',verified:false,coverage:{status:'unavailable',complete:false}})
  }
 }
}
export default createExpandedReadHandler()
