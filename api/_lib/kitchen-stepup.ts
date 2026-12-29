import {neon} from '@neondatabase/serverless'
import type {VercelRequest,VercelResponse} from '@vercel/node'
import {requireKitchenPassword} from './auth.js'
// Shared across clear and restore, persistent across serverless instances.
// Reserve each attempt atomically (including successful attempts); no password
// or IP is stored. Existing signed household session and signed review required.
export async function requireLimitedKitchenPassword(req:VercelRequest,res:VercelResponse){
 const password=req.body?.password
 if(typeof password!=='string'||!password||password.length>256){res.status(400).json({error:'Re-enter the household password in Hearth.'});return false}
 try{
  const sql=neon(process.env.DATABASE_URL!)
  const reserved=await sql`INSERT INTO household_kitchen_stepup_limit(household_key,window_start,attempts) VALUES ('primary',statement_timestamp(),1)
   ON CONFLICT(household_key) DO UPDATE SET
   window_start=CASE WHEN household_kitchen_stepup_limit.window_start<=statement_timestamp()-interval '5 minutes' THEN statement_timestamp() ELSE household_kitchen_stepup_limit.window_start END,
   attempts=CASE WHEN household_kitchen_stepup_limit.window_start<=statement_timestamp()-interval '5 minutes' THEN 1 ELSE household_kitchen_stepup_limit.attempts+1 END
   WHERE household_kitchen_stepup_limit.window_start<=statement_timestamp()-interval '5 minutes' OR household_kitchen_stepup_limit.attempts<5 RETURNING attempts`
  if(reserved.length!==1){res.setHeader('Retry-After','300');res.status(429).json({error:'Too many protected kitchen attempts. Wait five minutes and request a fresh review. Nothing changed.'});return false}
 }catch{res.status(503).json({error:'Protected password attempt verification unavailable. Nothing changed.'});return false}
 return requireKitchenPassword(req,res)
}
