import { createHash, createHmac, scryptSync, timingSafeEqual } from 'node:crypto'
import type { VercelRequest, VercelResponse } from '@vercel/node'

const COOKIE = 'hearth_session'
const EMBED_COOKIE = '__Host-hearth_embed'
const EMBED_SECONDS = 60 * 60 * 24
const SESSION_SECONDS = 60 * 60 * 24 * 30

function required(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`Missing server configuration: ${name}`)
  return value
}

function sign(payload: string) {
  return createHmac('sha256', required('SESSION_SECRET')).update(payload).digest('base64url')
}

export function verifyPassword(password: string) {
  const configured = process.env.HOUSEHOLD_PASSWORD
  if (configured) {
    const expected = createHash('sha256').update(configured).digest()
    const actual = createHash('sha256').update(password).digest()
    return timingSafeEqual(actual, expected)
  }
  const salt = Buffer.from(required('HOUSEHOLD_PASSWORD_SALT'), 'hex')
  const expected = Buffer.from(required('HOUSEHOLD_PASSWORD_HASH'), 'hex')
  const actual = scryptSync(password, salt, expected.length)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function createSessionCookie() {
  const payload = Buffer.from(JSON.stringify({ sub: 'shared-household', exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS })).toString('base64url')
  const token = `${payload}.${sign(payload)}`
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`
}

// Separate short-lived cookie for the Tello top-level site. No password or token is
// shared with the parent frame. Direct app sessions remain SameSite=Strict.
export function createEmbeddedSessionCookie() {
  const payload = Buffer.from(JSON.stringify({ sub: 'embedded-household', exp: Math.floor(Date.now() / 1000) + EMBED_SECONDS })).toString('base64url')
  return `${EMBED_COOKIE}=${payload}.${sign(payload)}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${EMBED_SECONDS}`
}
export function clearEmbeddedSessionCookie() {
  return `${EMBED_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`
}
export function clearSessionCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`
}

function parseCookie(header = '') {
  return Object.fromEntries(header.split(';').map(part => part.trim().split('=').map(decodeURIComponent)).filter(pair => pair.length === 2))
}

function hasSignedSession(req: VercelRequest, cookie: string, subject: string) {
  try {
    const token = parseCookie(req.headers.cookie)[cookie]
    if (!token) return false
    const [payload, signature] = token.split('.')
    if (!payload || !signature) return false
    const expected = Buffer.from(sign(payload))
    const actual = Buffer.from(signature)
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { sub?: string; exp?: number }
    return decoded.sub === subject && Number(decoded.exp) > Date.now() / 1000
  } catch { return false }
}

// Domain-separated, short-lived grant issued only by the authenticated Tello server.
export function hasTelloGrant(req: VercelRequest) {
  try {
    if (req.headers['sec-fetch-site'] !== 'same-origin') return false
    const key=process.env.TELLO_PANTRY_SERVICE_KEY
    if(!key||! /^[a-f0-9]{64}$/.test(key)) return false
    const auth=req.headers.authorization
    if(typeof auth!=='string'||auth.length>1024||!auth.startsWith('TelloEmbed '))return false
    const token=auth.slice(11)
    const [payload,sig,...extra]=token.split('.')
    if(extra.length||!payload||!/^[A-Za-z0-9_-]+$/.test(payload)||!sig||!/^[a-f0-9]{64}$/.test(sig))return false
    const expected=createHmac('sha256',key).update('hearth-tello-embedded-v1.'+payload).digest()
    if(!timingSafeEqual(Buffer.from(sig,'hex'),expected))return false
    const decoded=JSON.parse(Buffer.from(payload,'base64url').toString())
    const now=Math.floor(Date.now()/1000)
    return decoded.aud==='hearth-tello-embedded-v1'&&typeof decoded.nonce==='string'&&/^[a-f0-9-]{36}$/.test(decoded.nonce)&&Number.isSafeInteger(decoded.exp)&&decoded.exp>now&&decoded.exp<=now+300
  }catch{return false}
}

export function hasValidSession(req: VercelRequest) {
  // Browser API calls made inside the app are same-origin; refuse cross-site
  // requests bearing only the embedded cookie, even on read endpoints.
  return hasTelloGrant(req) || hasSignedSession(req, COOKIE, 'shared-household') ||
    (req.headers['sec-fetch-site'] === 'same-origin' && hasSignedSession(req, EMBED_COOKIE, 'embedded-household'))
}
export function requireSession(req: VercelRequest, res: VercelResponse) {
  if (hasValidSession(req)) return true
  res.status(401).json({ error: 'Authentication required' })
  return false
}

// Bulk inventory removal/restore is deliberately unavailable to embedded Tello
// grants and partitioned cookies. A direct household session plus a fresh
// password check is required for every destructive request.
export function requireDirectKitchenSession(req: VercelRequest, res: VercelResponse) {
  if (req.headers.authorization || req.headers['sec-fetch-site'] !== 'same-origin' || !hasSignedSession(req, COOKIE, 'shared-household')) {
    res.status(403).json({ error: 'Open Hearth directly and unlock the household to review this action.' }); return false
  }
  if(req.method==='POST'&&req.headers.origin!==('https://'+(req.headers['x-forwarded-host']||req.headers.host))){res.status(403).json({error:'Protected action requires the exact HTTPS Hearth origin.'});return false}
  return true
}
export function requireKitchenPassword(req: VercelRequest, res: VercelResponse) {
  const password=req.body?.password
  if(typeof password!=='string'||!password||password.length>256){res.status(400).json({error:'Re-enter the household password in Hearth.'});return false}
  try{if(!verifyPassword(password)){res.status(401).json({error:'Household password not recognized. Nothing changed.'});return false}}catch{res.status(503).json({error:'Password verification unavailable. Nothing changed.'});return false}
  return true
}

export function requireSameOrigin(req: VercelRequest, res: VercelResponse) {
  const origin = req.headers.origin
  const host = req.headers['x-forwarded-host'] || req.headers.host
  if (!origin || !host) { res.status(403).json({ error: 'Origin check failed' }); return false }
  try {
    if (new URL(origin).host !== host) { res.status(403).json({ error: 'Origin check failed' }); return false }
    return true
  } catch { res.status(403).json({ error: 'Origin check failed' }); return false }
}

export function noStore(res: VercelResponse) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0')
  res.setHeader('X-Content-Type-Options', 'nosniff')
}
