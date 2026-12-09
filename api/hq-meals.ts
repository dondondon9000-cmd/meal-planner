import { timingSafeEqual } from 'node:crypto'
import { neon } from '@neondatabase/serverless'
import type { VercelRequest, VercelResponse } from '@vercel/node'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })
  const key = process.env.HQ_MEALS_READ_KEY ?? ''
  const header = req.headers.authorization
  const match = typeof header === 'string' ? /^Bearer ([a-f0-9]{64})$/.exec(header) : null
  if (!/^[a-f0-9]{64}$/.test(key) || !match || !timingSafeEqual(Buffer.from(key), Buffer.from(match[1]))) {
    return res.status(401).json({ error: 'Unauthorized' })
  }
  try {
    if (!process.env.DATABASE_URL) return res.status(503).json({ error: 'Meal plan unavailable' })
    const sql = neon(process.env.DATABASE_URL)
    const rows = await sql`
      SELECT DISTINCT ON (s.slot->>'day', s.slot->>'kind')
        s.slot->>'day' AS day,
        s.slot->>'kind' AS kind,
        left(trim(r.recipe->>'title'), 200) AS title,
        nullif(s.slot->>'leftoverFrom', '') IS NOT NULL AS leftover
      FROM household_app_state AS h
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(h.state->'slots') = 'array' THEN h.state->'slots' ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS s(slot, position)
      LEFT JOIN LATERAL (
        SELECT recipe FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(h.state->'recipes') = 'array' THEN h.state->'recipes' ELSE '[]'::jsonb END
        ) AS a(recipe) WHERE recipe->>'id' = s.slot->>'recipeId' LIMIT 1
      ) AS r ON true
      WHERE h.household_key = 'primary'
        AND s.slot->>'day' IN ('0','1','2','3','4','5','6')
        AND s.slot->>'kind' IN ('Breakfast','Lunch','Dinner')
      ORDER BY s.slot->>'day', s.slot->>'kind', s.position
    `
    return res.status(200).json({ meals: rows.filter(row => row.title).map(row => ({
      day: Number(row.day), kind: row.kind, title: row.title, leftover: row.leftover === true,
    })) })
  } catch (error) {
    if ((error as { code?: string })?.code === '42P01') return res.status(200).json({ meals: [] })
    return res.status(503).json({ error: 'Meal plan unavailable' })
  }
}
