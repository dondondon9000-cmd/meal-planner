import { test,expect,vi } from 'vitest'
import { createSessionCookie,createEmbeddedSessionCookie,clearEmbeddedSessionCookie,hasValidSession } from './auth'
import type {VercelRequest} from '@vercel/node'
test('strict standalone session unchanged and embedded session requires same-origin API request',()=>{
 vi.stubEnv('SESSION_SECRET','synthetic-test-auth-key-not-production')
 try{
  const direct=createSessionCookie(),embed=createEmbeddedSessionCookie()
  expect(direct).toContain('SameSite=Strict')
  expect(embed).toContain('HttpOnly; Secure; SameSite=None; Partitioned')
  const request=(cookie:string,site?:string)=>({headers:{cookie:cookie.split(';')[0],'sec-fetch-site':site}} as VercelRequest)
  expect(hasValidSession(request(direct))).toBe(true)
  expect(hasValidSession(request(embed,'same-origin'))).toBe(true)
  expect(hasValidSession(request(embed,'cross-site'))).toBe(false)
  expect(hasValidSession(request(embed))).toBe(false)
  expect(hasValidSession(request(embed.replace('__Host-hearth_embed','hearth_session'),'same-origin'))).toBe(false)
  expect(clearEmbeddedSessionCookie()).toContain('Partitioned; Max-Age=0')
 }finally{vi.unstubAllEnvs()}
})
import { createHmac } from 'node:crypto'
test('Tello grant only works for same-origin API, expires and rejects tampering or raw service key',()=>{
 const key='a'.repeat(64);vi.stubEnv('TELLO_PANTRY_SERVICE_KEY',key)
 try{
  const mint=(claims:object)=>{const payload=Buffer.from(JSON.stringify(claims)).toString('base64url');return payload+'.'+createHmac('sha256',key).update('hearth-tello-embedded-v1.'+payload).digest('hex')}
  const claims={aud:'hearth-tello-embedded-v1',nonce:'11111111-1111-4111-8111-111111111111',exp:Math.floor(Date.now()/1000)+200}
  const token=mint(claims)
  const request=(auth:string,site='same-origin')=>({headers:{authorization:auth,'sec-fetch-site':site}} as VercelRequest)
  expect(hasValidSession(request('TelloEmbed '+token))).toBe(true)
  expect(hasValidSession(request('TelloEmbed '+token,'cross-site'))).toBe(false)
  expect(hasValidSession(request('Bearer '+key))).toBe(false)
  expect(hasValidSession(request('TelloEmbed '+token.slice(0,-2)+'zz'))).toBe(false)
  expect(hasValidSession(request('TelloEmbed '+mint({...claims,exp:1})))).toBe(false)
  expect(hasValidSession(request('TelloEmbed '+mint({...claims,aud:'wrong'})))).toBe(false)
  expect(hasValidSession(request('TelloEmbed '+mint({...claims,exp:claims.exp+99999})))).toBe(false)
 }finally{vi.unstubAllEnvs()}
})
