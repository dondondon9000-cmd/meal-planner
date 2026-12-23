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
