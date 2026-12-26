import { neon } from '@neondatabase/serverless'
import { initialPantry, seedMembers, seedRecipes, seedSlots } from '../../src/model.js'

export type AppState = {
  recipes: unknown[]
  members: unknown[]
  slots: unknown[]
  pantry: unknown[]
  manualItems: unknown[]
  groceryChecks: Record<string, boolean>
  storeOverrides: Record<string, string>
  preferences: Record<string, unknown>
}

const defaultState: AppState = {
  recipes: seedRecipes,
  members: seedMembers,
  slots: seedSlots,
  pantry: initialPantry,
  manualItems: [
    { id: 'dog-food', name: 'Bramble’s dog food', amount: 1, unit: 'bag', category: 'Pet', store: 'Walmart', checked: false, source: 'pet' },
    { id: 'dish-tabs', name: 'Dishwasher tablets', amount: 1, unit: 'box', category: 'Household', store: 'Walmart', checked: false, source: 'manual' },
  ],
  groceryChecks: {},
  storeOverrides: {},
  preferences: { cuisine: 'Flexible', cookingLimit: 45, budget: 'Balanced', weekBegins: 'Monday' },
}

function client() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('Missing server configuration: DATABASE_URL')
  return neon(url)
}

export async function ensureStateTable() {
  const sql = client()
  await sql`create table if not exists household_app_state (
    household_key text primary key,
    state jsonb not null,
    revision bigint not null default 1,
    updated_at timestamptz not null default now()
  )`
  await sql`insert into household_app_state (household_key, state)
    values ('primary', ${JSON.stringify(defaultState)}::jsonb)
    on conflict (household_key) do nothing`
}

export async function readState() {
  await ensureStateTable()
  const sql = client()
  const rows = await sql`select state, revision, updated_at from household_app_state where household_key = 'primary'`
  return { state: rows[0].state as AppState, revision: Number(rows[0].revision), updatedAt: rows[0].updated_at }
}

// Private recipe GET adapters never initialize, seed demo data, or fetch
// unrelated household fields. A missing/malformed source must stay unavailable.
export async function readExistingRecipeLibrary(): Promise<unknown[]> {
  const sql = client()
  const rows = await sql`select state->'recipes' as recipes from household_app_state where household_key = 'primary'`
  if (rows.length !== 1 || !Array.isArray(rows[0].recipes)) throw new Error('Recipe library unavailable')
  return rows[0].recipes
}

export async function readExistingRecipeMatchState(): Promise<Pick<AppState,'recipes'|'pantry'|'members'>> {
  const sql = client()
  const rows = await sql`select state->'recipes' as recipes, state->'pantry' as pantry,
      state->'members' as members from household_app_state where household_key = 'primary'`
  if (rows.length !== 1 || !Array.isArray(rows[0].recipes) || !Array.isArray(rows[0].pantry) || !Array.isArray(rows[0].members)) {
    throw new Error('Recipe matching source unavailable')
  }
  return { recipes: rows[0].recipes, pantry: rows[0].pantry, members: rows[0].members }
}

export async function writeState(state: AppState, expectedRevision?: number) {
  await ensureStateTable()
  const sql = client()
  if (expectedRevision !== undefined) {
    const rows = await sql`update household_app_state
      set state = ${JSON.stringify(state)}::jsonb, revision = revision + 1, updated_at = now()
      where household_key = 'primary' and revision = ${expectedRevision}
      returning revision, updated_at`
    if (!rows.length) return null
    return { revision: Number(rows[0].revision), updatedAt: rows[0].updated_at }
  }
  const rows = await sql`update household_app_state
    set state = ${JSON.stringify(state)}::jsonb, revision = revision + 1, updated_at = now()
    where household_key = 'primary'
    returning revision, updated_at`
  return { revision: Number(rows[0].revision), updatedAt: rows[0].updated_at }
}

export async function readExistingRecipeRevision():Promise<{recipes:unknown[];revision:number}>{
 const sql=client(),rows=await sql`SELECT state->'recipes' AS recipes,revision FROM household_app_state WHERE household_key='primary'`
 if(rows.length!==1||!Array.isArray(rows[0].recipes)||!Number.isSafeInteger(Number(rows[0].revision))||Number(rows[0].revision)<1)throw Error('Recipe library unavailable')
 return {recipes:rows[0].recipes,revision:Number(rows[0].revision)}
}
export async function writeExistingRecipes(recipes:unknown[],expectedRevision:number,proofExpiry:number){
 const sql=client(),rows=await sql`WITH locked AS MATERIALIZED (SELECT household_key FROM household_app_state WHERE household_key='primary' AND revision=${expectedRevision} FOR UPDATE),
  permitted AS MATERIALIZED (SELECT household_key FROM locked WHERE clock_timestamp()<to_timestamp(${proofExpiry}::double precision/1000))
  UPDATE household_app_state SET state=jsonb_set(state,'{recipes}',${JSON.stringify(recipes)}::jsonb),revision=revision+1,updated_at=now() WHERE household_key='primary' AND EXISTS(SELECT 1 FROM permitted) RETURNING state->'recipes' AS recipes,revision`
 return rows.length===1?{recipes:rows[0].recipes as unknown[],revision:Number(rows[0].revision)}:null
}
