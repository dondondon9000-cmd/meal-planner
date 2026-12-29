import { KitchenClearReview } from './KitchenClearReview'
import { embeddedTello, TELLO_ORIGIN, readTelloNavigation, telloManualView, telloNavigationResult, type Navigation } from './tello-bridge'
import { acceptTelloGrant, clearTelloGrant, hasTelloGrant, householdFetch } from './tello-session'
import { usePantryDraft } from './use-pantry-draft'
import { bulkPutAway, allowedLocations } from './pantry-draft'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type FormEvent, type ReactElement } from 'react'
import {
  AlertTriangle, Archive, BookOpen, Boxes, CalendarDays, Camera, Check, ChevronLeft, ChevronRight, CirclePlus,
  ChefHat, Clock3, Download, ExternalLink, Flame, FlaskConical, GripVertical, Heart, Home, Leaf, Link2, ListChecks,
  MoreHorizontal, NotebookPen, PackageCheck, KeyRound, Plus, Receipt, Refrigerator, RotateCcw, ScanBarcode, Search, Settings2,
  ShoppingBasket, Smartphone, Snowflake, Sparkles, Star, ThermometerSnowflake, Trash2, TrendingUp, Users, WandSparkles, X,
} from 'lucide-react'
const BarcodeScannerDialog = lazy(() => import('./BarcodeScanner').then(m => ({ default: m.BarcodeScannerDialog })))
const Insights = lazy(() => import('./Insights').then(m => ({ default: m.Insights })))
import {
  buildGroceryList, buildWeekDraft, categoryFor, days, daysUntilExpiration, findPantryItem, formatAmount, fullnessLabels, fullnessLevels, initialPantry, isExpired, isExpiringSoon,
  locationColor, locationZoneColors, locationZoneOf, locationZones, matchRecipesToPantry, pantryLocationsByZone, resolvePantryMatch,
  mealKinds, parseIngredientLine, parsePantryEntry, seedMembers, seedRecipes, seedSlots,
  type GroceryItem, type HistoryEvent, type HistoryEventType, type Ingredient, type LocationZone, type MealKind, type MealSlot, type Member, type PantryItem, type Recipe, type Room,
} from './model'

const zoneIcons: Record<LocationZone, typeof Archive> = {
  'Pantry': Archive, 'Fridge': Refrigerator, 'Deep Freezer 1': Snowflake,
  'Deep Freezer 2': ThermometerSnowflake, 'Spice Shelf': FlaskConical, 'Cabinets': Boxes,
}

// Downsizes a receipt photo client-side before it ever leaves the browser — a full-resolution
// phone photo can be 5-10MB, well past what the API route (and Vercel's request body limit)
// will accept, and a receipt is just text, so a modest JPEG re-encode loses nothing the model
// needs to read it.
function compressImageForUpload(file: File): Promise<{ data: string; mediaType: string }> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      URL.revokeObjectURL(url)
      const maxDim = 1600
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(img.width * scale)
      canvas.height = Math.round(img.height * scale)
      const ctx = canvas.getContext('2d')
      if (!ctx) { reject(new Error('Could not process that photo')); return }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      const [, base64] = canvas.toDataURL('image/jpeg', 0.82).split(',')
      resolve({ data: base64, mediaType: 'image/jpeg' })
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that photo')) }
    img.src = url
  })
}

declare global {
  interface Document {
    modelContext?: {
      registerTool: (tool: {
        name: string; title?: string; description: string; inputSchema: object;
        annotations?: { readOnlyHint?: boolean; untrustedContentHint?: boolean };
        execute: (input: unknown) => unknown | Promise<unknown>;
      }, options?: { signal?: AbortSignal }) => void | Promise<void>
    }
  }
}

const roomInfo: Record<Room, { label: string; eyebrow: string; icon: typeof Home }> = {
  hearth: { label: 'The Hearth', eyebrow: 'Plan the week', icon: Flame },
  recipes: { label: 'Recipe Library', eyebrow: 'Find something good', icon: BookOpen },
  pantry: { label: 'Enchanted Pantry', eyebrow: 'Use what you have', icon: Archive },
  shopping: { label: 'Kitchen Table', eyebrow: 'Shop together', icon: ShoppingBasket },
  household: { label: 'Household Book', eyebrow: 'People & preferences', icon: Users },
  insights: { label: 'Insights', eyebrow: 'See the trends', icon: TrendingUp },
}

type AddTarget = { day: number; kind: MealKind } | null
type Toast = { id: number; text: string }
type ConnectionState = 'checking' | 'local' | 'locked' | 'online' | 'saving' | 'error'
type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

function useStoredState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try { return JSON.parse(localStorage.getItem(key) || '') as T } catch { return initial }
  })
  useEffect(() => { try{localStorage.setItem(key, JSON.stringify(value))}catch{/* Embedded storage may be unavailable; shared state remains server-backed. */} }, [key, value])
  return [value, setValue] as const
}

function App() {
  const [embedded] = useState(embeddedTello)
  const [directClear]=useState(()=>!embedded&&window.top===window.self&&new URLSearchParams(window.location.search).get('clearKitchen')==='1')
  const [room, setRoom] = useState<Room>(directClear?'pantry':'hearth')
  const currentRoomRef=useRef<Room>(directClear?'pantry':'hearth')
  const telloNavigationRef=useRef<Navigation|null>(null)
  const [focusedGrocery,setFocusedGrocery]=useState<{requestId:number;itemId:string;revision:number}|null>(null)
  const focusedGroceryAck=useRef(0)
  const [focusedSection,setFocusedSection]=useState<{request:Navigation;epoch:number}|null>(null)
  const focusedSectionAck=useRef(0)
  const manualNavigationEpoch=useRef(0)
  const [recipes, setRecipes] = useStoredState<Recipe[]>('hh-recipes', seedRecipes)
  const [members, setMembers] = useStoredState<Member[]>('hh-members', seedMembers)
  const [slots, setSlots] = useStoredState<MealSlot[]>('hh-slots', seedSlots)
  const [pantry, setPantry] = useStoredState<PantryItem[]>('hh-pantry', initialPantry)
  const [manualItems, setManualItems] = useStoredState<GroceryItem[]>('hh-manual', [
    { id: 'dog-food', name: 'Bramble’s dog food', amount: 1, unit: 'bag', category: 'Pet', store: 'Walmart', checked: false, source: 'pet' },
    { id: 'dish-tabs', name: 'Dishwasher tablets', amount: 1, unit: 'box', category: 'Household', store: 'Walmart', checked: false, source: 'manual' },
  ])
  const [weekOffset, setWeekOffset] = useState(0)
  const [addTarget, setAddTarget] = useState<AddTarget>(null)
  const [detail, setDetail] = useState<Recipe | null>(null)
  const [selectedRecipe, setSelectedRecipe] = useState<string>('')
  const [selectedDiners, setSelectedDiners] = useState<string[]>(members.filter(m => m.kind === 'human').map(m => m.id))
  const [toast, setToast] = useState<Toast | null>(null)
  const [groceryChecks, setGroceryChecks] = useStoredState<Record<string, boolean>>('hh-checks', {})
  const [storeOverrides, setStoreOverrides] = useStoredState<Record<string, string>>('hh-stores', {})
  const [preferences, setPreferences] = useStoredState<Record<string, unknown>>('hh-preferences', { cuisine: 'Flexible', cookingLimit: 45, budget: 'Balanced', weekBegins: 'Monday' })
  const [history, setHistory] = useStoredState<HistoryEvent[]>('hh-history', [])
  const [connection, setConnection] = useState<ConnectionState>('checking')
  const connectionRef=useRef(connection);connectionRef.current=connection
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null)
  const [installed, setInstalled] = useState(() => window.matchMedia('(display-mode: standalone)').matches)
  const revisionRef = useRef(0)
  const remoteLoadedRef = useRef(false)
  const suppressSaveRef = useRef(false)
  const savingRef = useRef(false)
  const dirtyRef = useRef(false)
  const saveSequenceRef = useRef(0)
  const remoteGenerationRef = useRef(0)
  const sharedDraft = usePantryDraft(pantry, connection === 'online' || connection === 'saving' || (connection === 'error' && remoteLoadedRef.current))

  useEffect(() => {
    const ready = (event: Event) => { event.preventDefault(); setInstallPrompt(event as InstallPromptEvent) }
    const complete = () => { setInstalled(true); setInstallPrompt(null) }
    window.addEventListener('beforeinstallprompt', ready)
    window.addEventListener('appinstalled', complete)
    return () => { window.removeEventListener('beforeinstallprompt', ready); window.removeEventListener('appinstalled', complete) }
  }, [])

  const plannedGroceries = useMemo(() => buildGroceryList(slots, recipes, pantry).map(item => ({
    ...item, checked: groceryChecks[item.id] ?? false, store: storeOverrides[item.name] || item.store || 'Walmart',
  })), [slots, recipes, pantry, groceryChecks, storeOverrides])
  const groceries = [...plannedGroceries, ...manualItems]

  const householdState = useMemo(() => ({ recipes, members, slots, pantry, manualItems, groceryChecks, storeOverrides, preferences }), [recipes, members, slots, pantry, manualItems, groceryChecks, storeOverrides, preferences])

  const applyRemoteState = (payload: { state: Partial<typeof householdState>; revision: number }) => {
    suppressSaveRef.current = true
    remoteGenerationRef.current++
    dirtyRef.current = false
    if (Array.isArray(payload.state.recipes)) setRecipes(payload.state.recipes)
    if (Array.isArray(payload.state.members)) setMembers(payload.state.members)
    if (Array.isArray(payload.state.slots)) setSlots(payload.state.slots)
    if (Array.isArray(payload.state.pantry)) setPantry(payload.state.pantry)
    if (Array.isArray(payload.state.manualItems)) setManualItems(payload.state.manualItems)
    if (payload.state.groceryChecks) setGroceryChecks(payload.state.groceryChecks)
    if (payload.state.storeOverrides) setStoreOverrides(payload.state.storeOverrides)
    if (payload.state.preferences) setPreferences(payload.state.preferences)
    revisionRef.current = payload.revision
    remoteLoadedRef.current = true
  }

  const loadRemoteState = async () => {
    const response = await householdFetch('/api/state', { credentials: 'same-origin', cache: 'no-store' })
    if (response.status === 401) { setConnection('locked'); return false }
    if (!response.ok) throw new Error('Household storage unavailable')
    applyRemoteState(await response.json())
    setConnection('online')
    return true
  }

  useEffect(() => {
    if(embedded)return
    let active = true
    householdFetch('/api/session', { credentials: 'same-origin', cache: 'no-store' }).then(async response => {
      const data = await response.json()
      if (!active) return
      if (data.persistence !== 'neon') { setConnection('local'); return }
      if (!data.authenticated) { setConnection('locked'); return }
      await loadRemoteState()
    }).catch(() => { if (active) setConnection('local') })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if(!embedded)return
    let live=true, nonce='', pending=false, timeout=0
    function refresh(){
      if(!live||pending)return
      if(!hasTelloGrant())setConnection('checking')
      nonce=crypto.randomUUID();pending=true
      window.parent.postMessage({type:'tello-grocery-auth-request',nonce},TELLO_ORIGIN)
      timeout=window.setTimeout(()=>{pending=false;if(!hasTelloGrant())setConnection('locked')},12000)
    }
    async function receive(e:MessageEvent){
      if(!live||!pending||e.origin!==TELLO_ORIGIN||e.source!==window.parent||e.data?.nonce!==nonce)return
      if(e.data?.type==='tello-grocery-auth-error'){pending=false;window.clearTimeout(timeout);if(!hasTelloGrant())setConnection('locked');return}
      if(!acceptTelloGrant(e,window.parent,nonce))return
      pending=false;window.clearTimeout(timeout)
      if(!remoteLoadedRef.current){try{await loadRemoteState()}catch{if(live)setConnection('locked')}}
      else if(live)setConnection(current=>current==='locked'||current==='checking'?'online':current)
    }
    const visible=()=>{if(document.visibilityState==='visible')refresh()}
    const ping=(e:MessageEvent)=>{if(e.origin===TELLO_ORIGIN&&e.source===window.parent&&e.data?.type==='tello-grocery-ping')refresh()}
    window.addEventListener('message',receive);window.addEventListener('message',ping)
    document.addEventListener('visibilitychange',visible);window.addEventListener('focus',visible)
    refresh();const interval=window.setInterval(refresh,60000)
    return()=>{live=false;window.clearInterval(interval);window.clearTimeout(timeout);window.removeEventListener('message',receive);window.removeEventListener('message',ping);document.removeEventListener('visibilitychange',visible);window.removeEventListener('focus',visible);clearTelloGrant()}
  },[embedded])

  useEffect(() => {
    if (!remoteLoadedRef.current || (connection !== 'online' && connection !== 'saving')) return
    if (suppressSaveRef.current) { suppressSaveRef.current = false; return }
    dirtyRef.current = true
    const sequence = ++saveSequenceRef.current
    const generation = remoteGenerationRef.current
    let timer = 0, cancelled = false
    const save = async () => {
      if (cancelled || sequence !== saveSequenceRef.current || generation !== remoteGenerationRef.current) return
      if (savingRef.current) { timer = window.setTimeout(save, 100); return }
      if (connectionRef.current !== 'online' && connectionRef.current !== 'saving') return
      // A previous local save may have advanced the revision while this edit
      // waited. Only rebase onto our own verified saves, never a remote reload.
      const expectedRevision = revisionRef.current
      savingRef.current = true; setConnection('saving')
      try {
        const response = await householdFetch('/api/state', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: householdState, revision: expectedRevision }) })
        const result = await response.json()
        if (generation !== remoteGenerationRef.current) return
        if (response.status === 409) { applyRemoteState(result); notify('Another device changed the household. Unsaved changes were not applied; review the shared state.'); setConnection('online'); return }
        if (!response.ok || result.revision !== expectedRevision+1) throw new Error(result.error || 'Save not verified')
        revisionRef.current = result.revision
        if (sequence === saveSequenceRef.current) dirtyRef.current = false
        setConnection('online')
      } catch { if (generation === remoteGenerationRef.current) setConnection('error') } finally { savingRef.current = false }
    }
    timer = window.setTimeout(save, 650)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [householdState])

  useEffect(() => {
    if (connection !== 'online') return
    const timer = window.setInterval(async () => {
      if (savingRef.current || dirtyRef.current) return
      try {
        const response = await householdFetch('/api/state', { credentials: 'same-origin', cache: 'no-store' })
        if (!response.ok) return
        const payload = await response.json()
        if (!dirtyRef.current && !savingRef.current && payload.revision > revisionRef.current) { applyRemoteState(payload); notify('Household changes synced') }
      } catch { /* The next poll retries quietly. */ }
    }, 8000)
    return () => window.clearInterval(timer)
  }, [connection])

  useEffect(() => {
    const context = document.modelContext
    if (!context?.registerTool) return
    const lifecycle = new AbortController()
    try {
      void Promise.resolve(context.registerTool({
        name: 'add_grocery_items',
        title: 'Add grocery items',
        description: 'Add one or more manual grocery, household, or pet items to the visible Kitchen Table list.',
        inputSchema: {
          type: 'object', additionalProperties: false, required: ['items'],
          properties: { items: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string', minLength: 1, maxLength: 120 }, category: { type: 'string', enum: ['Other', 'Household', 'Pet', 'Produce', 'Pantry', 'Dairy', 'Meat', 'Bakery'] }, store: { type: 'string', enum: ['Walmart', 'Farmers Market', 'Mercado'] } } } } },
        },
        annotations: { readOnlyHint: false, untrustedContentHint: false },
        execute(input) {
          const payload = input as { items?: Array<{ name?: string; category?: string; store?: string }> }
          if (!Array.isArray(payload.items) || !payload.items.length || payload.items.some(item => typeof item.name !== 'string' || !item.name.trim())) throw new Error('items must contain at least one non-empty name')
          const added = payload.items.map(item => ({ id: crypto.randomUUID(), name: item.name!.trim(), amount: 1, unit: 'each', category: item.category || 'Other', store: item.store || 'Walmart', checked: false, source: 'manual' as const }))
          setManualItems(current => [...current, ...added])
          nav('shopping')
          return { added: added.map(item => ({ id: item.id, name: item.name, store: item.store })), count: added.length }
        },
      }, { signal: lifecycle.signal })).catch(() => undefined)
    } catch { /* Unsupported preview implementations should not affect the app. */ }
    return () => lifecycle.abort()
  }, [setManualItems])

  const notify = (text: string) => {
    const next = { id: Date.now(), text }; setToast(next)
    window.setTimeout(() => setToast(current => current?.id === next.id ? null : current), 2600)
  }

  // Automatic activity tracking for the Insights page. Mirrors every event into this
  // device's local history (so the demo and offline use still show trends) and, when a
  // shared household is connected, also appends it server-side - a separate insert-only
  // table, not the single overwritten state blob, so years of activity never have to be
  // resent on an unrelated save.
  const logHistory = (type: HistoryEventType, payload: Record<string, unknown>) => {
    const event: HistoryEvent = { id: crypto.randomUUID(), type, payload, occurredAt: new Date().toISOString() }
    setHistory(current => [...current, event].slice(-2000))
    if (connection === 'online') {
      householdFetch('/api/history', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: [{ type, payload }] }) }).catch(() => undefined)
    }
  }

  useEffect(() => {
    if (room !== 'insights' || connection !== 'online') return
    let active = true
    householdFetch('/api/history', { credentials: 'same-origin', cache: 'no-store' })
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (active && Array.isArray(data?.events)) setHistory(data.events) })
      .catch(() => undefined)
    return () => { active = false }
  }, [room, connection])

  const updateRecipe = (id: string, patch: Partial<Recipe>) => {
    setRecipes(current => current.map(recipe => recipe.id === id ? { ...recipe, ...patch } : recipe))
    setDetail(current => current?.id === id ? { ...current, ...patch } : current)
  }

  const markCooked = (recipe: Recipe, slot?: MealSlot) => {
    updateRecipe(recipe.id, { cookedCount: (recipe.cookedCount || 0) + 1, lastCookedAt: new Date().toISOString() })
    logHistory('meal_cooked', {
      recipeId: recipe.id, title: recipe.title, cuisine: recipe.cuisine, minutes: recipe.minutes, cost: recipe.cost,
      servings: slot?.servings ?? recipe.servings, diners: slot?.diners.length ?? null, leftover: Boolean(slot?.leftoverFrom),
    })
    notify(`${recipe.title} added to cooking history`)
  }

  const openAdd = (day: number, kind: MealKind) => {
    setAddTarget({ day, kind }); setSelectedRecipe('');
    setSelectedDiners(members.filter(m => m.kind === 'human').map(m => m.id))
  }

  const addMeal = () => {
    if (!addTarget || !selectedRecipe || selectedDiners.length === 0) return
    const recipe = recipes.find(r => r.id === selectedRecipe)!
    setSlots(current => [...current.filter(s => !(s.day === addTarget.day && s.kind === addTarget.kind)), {
      id: crypto.randomUUID(), ...addTarget, recipeId: recipe.id, diners: selectedDiners, servings: selectedDiners.length,
    }])
    setAddTarget(null); notify(`${recipe.title} added to ${days[addTarget.day]} ${addTarget.kind.toLowerCase()}`)
  }

  const authenticated=()=>hasTelloGrant()&&remoteLoadedRef.current&&['online','saving'].includes(connectionRef.current)
  const nav = (next: Room, source:'manual'|'tello'='manual', scrollTop=true) => {
    const previous=currentRoomRef.current
    setFocusedGrocery(null);setFocusedSection(null)
    currentRoomRef.current=next;setRoom(next);if(scrollTop)window.scrollTo({top:0,behavior:'smooth'})
    if(source==='manual'&&previous!==next){
      manualNavigationEpoch.current++
      if(embedded){
        const receipt=telloManualView(telloNavigationRef.current,next,authenticated(),previous)
        if(receipt)window.parent.postMessage(receipt,TELLO_ORIGIN)
      }
    }
  }

  // Install the listener for the whole embedded lifetime; a connection state
  // re-render must not cancel an outstanding navigation acknowledgement.
  useEffect(() => {
    if(!embedded)return
    let active=true
    const send=(data:object)=>window.parent.postMessage(data,TELLO_ORIGIN)
    const ready=()=>send({type:'tello-grocery-ready',authenticated:authenticated()})
    const listener=async(event:MessageEvent)=>{
      if(event.origin!==TELLO_ORIGIN||event.source!==window.parent)return
      if(event.data?.type==='tello-grocery-ping'){ready();return}
      const request=readTelloNavigation(event,window.parent);if(!request)return
      if(!authenticated()){send(telloNavigationResult(request,telloNavigationRef.current,currentRoomRef.current,false,false,false,false));return}
      if(telloNavigationRef.current&&request.id<=telloNavigationRef.current.id){
        send(telloNavigationResult(request,telloNavigationRef.current,currentRoomRef.current,true,false,false,false));return
      }
      telloNavigationRef.current=request
      const epoch=manualNavigationEpoch.current
      nav(request.room,'tello',!request.focusSection)
      if(request.focusSection==='needs_location'||request.focusSection==='clear_kitchen'){setFocusedSection({request,epoch});return}
      let synced=true
      if(request.householdRevision!==undefined){
        if(savingRef.current||dirtyRef.current)synced=false
        else try{
          const response=await householdFetch('/api/state',{credentials:'same-origin',cache:'no-store'})
          if(!response.ok)throw Error()
          const payload=await response.json()
          if(!active||!authenticated()||savingRef.current||dirtyRef.current||!Number.isSafeInteger(payload.revision)||payload.revision<request.householdRevision)synced=false
          else if(payload.revision>revisionRef.current)applyRemoteState(payload)
        }catch{synced=false}
      }
      if(request.draftRevision!==undefined){
        if(!active||!authenticated())synced=false
        else try{synced=(await sharedDraft.refresh(request.draftRevision))&&synced}catch{synced=false}
      }
      if(!active)return
      const result=telloNavigationResult(request,telloNavigationRef.current,currentRoomRef.current,authenticated(),epoch===manualNavigationEpoch.current,synced)
      if(result.ok&&!request.focusItemId&&(request.householdRevision!==undefined||request.draftRevision!==undefined))notify(synced?'Tello changes synced':'Tello saved the change. Your local edits are retained; waiting to sync.')
      send(result)
      if(request.focusItemId&&result.ok){
        if(synced&&request.householdRevision!==undefined)setFocusedGrocery({requestId:request.id,itemId:request.focusItemId,revision:request.householdRevision})
        else send({type:'tello-grocery-focus-result',id:request.id,focusItemId:request.focusItemId,ok:false})
      }
    }
    window.addEventListener('message',listener)
    return()=>{active=false;window.removeEventListener('message',listener)}
  },[embedded])
  useEffect(()=>{
    if(embedded)window.parent.postMessage({type:'tello-grocery-ready',authenticated:authenticated()},TELLO_ORIGIN)
  },[embedded,connection])
  const focusedItem=focusedGrocery&&revisionRef.current>=focusedGrocery.revision?pantry.find(i=>i.id===focusedGrocery.itemId&&i.confirmed):undefined
  useEffect(()=>{
    if(!embedded||!focusedGrocery||focusedGroceryAck.current===focusedGrocery.requestId||telloNavigationRef.current?.id!==focusedGrocery.requestId||room!=='pantry'||!authenticated())return
    const actual=document.querySelector('[data-tello-focused-grocery]')
    const ok=Boolean(focusedItem&&actual?.getAttribute('data-tello-focused-grocery')===focusedItem.id)
    focusedGroceryAck.current=focusedGrocery.requestId
    if(ok)(actual as HTMLElement).focus()
    window.parent.postMessage({type:'tello-grocery-focus-result',id:focusedGrocery.requestId,focusItemId:focusedGrocery.itemId,ok},TELLO_ORIGIN)
  },[embedded,focusedGrocery,focusedItem,room,connection])
  // Focus the actual rendered waiting-list section, not just the pantry
  // room. Only its correlated, current authenticated receipt can confirm it.
  useEffect(()=>{
    if(!embedded||!focusedSection||focusedSectionAck.current===focusedSection.request.id)return
    const {request,epoch}=focusedSection
    const current=telloNavigationResult(request,telloNavigationRef.current,currentRoomRef.current,authenticated(),epoch===manualNavigationEpoch.current,true)
    if(!current.ok||room!=='pantry'||sharedDraft.status!=='Saved · synced across devices')return
    const section=request.focusSection;const element=document.querySelector<HTMLElement>(section==='clear_kitchen'?'[data-tello-section="clear_kitchen"]':'[data-tello-section="needs_location"]')
    let sectionFocused=false
    if(element?.isConnected){try{element.scrollIntoView({block:'start',behavior:'auto'});element.focus({preventScroll:true});sectionFocused=document.activeElement===element}catch{/* No focus receipt on a failed scroll. */}}
    focusedSectionAck.current=request.id
    window.parent.postMessage({...current,ok:sectionFocused,synced:sectionFocused,focusSection:section,sectionFocused},TELLO_ORIGIN)
  },[embedded,focusedSection,room,connection,sharedDraft.status])
  // Direct, isolated destructive review: no editable pantry behind the form.
  const kitchenReady=()=>connectionRef.current==='online'&&remoteLoadedRef.current&&!dirtyRef.current&&!savingRef.current&&sharedDraft.isSynced()
  const refreshKitchen=async()=>{if(dirtyRef.current||savingRef.current)throw Error('Local edits are pending');const response=await householdFetch('/api/state',{credentials:'same-origin',cache:'no-store'});if(!response.ok)throw Error('Household refresh failed');const payload=await response.json();if(dirtyRef.current||savingRef.current||!Number.isSafeInteger(payload.revision))throw Error('Local edits are pending');applyRemoteState(payload);if(!await sharedDraft.refresh())throw Error('Draft refresh unavailable')}
  if(directClear)return <div className="app"><main><h1>Protected kitchen inventory review</h1>{connection==='locked'?<LoginDialog onAuthenticated={loadRemoteState}/>:<KitchenClearReview ready={connection==='online'&&sharedDraft.status==='Saved · synced across devices'&&!dirtyRef.current&&!savingRef.current} isReady={kitchenReady} onClose={()=>window.location.assign('/')} onVerified={refreshKitchen}/>}</main></div>
  // Private embedded mode does not show or persist a demo as real household data.
  if(embedded&&(!remoteLoadedRef.current||connection==='locked'||connection==='checking'||!hasTelloGrant())){
    return <div className="app"><main><h1>Hearth &amp; Harvest</h1><p>Connect your private household inside Donny Tello.</p><a href="/" target="_blank" rel="noopener noreferrer">Open grocery app directly</a></main><p role="status">{connection==='checking'?'Connecting through Donny Tello…':'Private connection unavailable. Reload Tello’s grocery workspace to retry.'}</p></div>
  }
  return (
    <div className={`app room-${room}`}>
      <div className="ambient" aria-hidden="true"><i /><i /><i /></div>
      <header className="topbar">
        <button className="brand" onClick={() => nav('hearth')} aria-label="Go to The Hearth">
          <span className="brand-mark"><Flame size={21} /></span>
          <span><b>Hearth &amp; Harvest</b><small>Willowmere Household</small></span>
        </button>
        <div className={`sync-pill ${connection}`}><span /> {connection === 'online' ? 'Shared hearth · synced' : connection === 'saving' ? 'Saving household changes…' : connection === 'locked' ? 'Shared hearth · locked' : connection === 'error' ? 'Sync paused · retrying' : connection === 'checking' ? 'Checking the shared hearth…' : 'Demo hearth · saved locally'}</div>
        <button className="round-button" onClick={() => nav('household')} aria-label="Open settings"><Settings2 size={20} /></button>
      </header>

      <main>
        <section className="room-heading">
          <div>
            <p className="eyebrow">{roomInfo[room].eyebrow}</p>
            <h1>{roomInfo[room].label}</h1>
          </div>
          {room === 'hearth' && <WeekPicker offset={weekOffset} onChange={setWeekOffset} />}
        </section>

        {room === 'hearth' && <Hearth slots={slots} recipes={recipes} members={members} onAdd={openAdd} onDetail={setDetail} onRemove={id => { setSlots(s => s.filter(x => x.id !== id)); notify('Meal removed') }} onLeftovers={(slot, servings) => { setAddTarget({ day: Math.min(6, slot.day + 1), kind: 'Lunch' }); setSelectedRecipe(slot.recipeId); setSelectedDiners(members.filter(m => m.kind === 'human').slice(0, servings).map(m => m.id)); notify(`${servings} leftover servings ready to place`) }} onMove={(slot, direction) => setSlots(current => current.map(s => s.id === slot.id ? { ...s, day: Math.max(0, Math.min(6, s.day + direction)) } : s))} onCooked={markCooked} onBuildWeek={() => { const next = buildWeekDraft(recipes, members, preferences, slots); const added = next.length - slots.length; setSlots(next); notify(added ? `${added} open dinners filled` : 'Every dinner already has a plan') }} onShopping={() => nav('shopping')} groceryCount={groceries.filter(i => !i.checked).length} />}
        {room === 'recipes' && <Recipes recipes={recipes} setRecipes={setRecipes} members={members} preferences={preferences} pantry={pantry} onDetail={setDetail} onAdd={(recipe) => { setSelectedRecipe(recipe.id); setAddTarget({ day: 0, kind: 'Dinner' }) }} notify={notify} />}
        {room==='pantry'&&focusedSection?.request.focusSection==='clear_kitchen'&&<KitchenClearReview key={focusedSection.request.id} embedded ready={false} onClose={()=>setFocusedSection(null)} onVerified={async()=>{throw Error('Open Hearth directly')}}/>}
        {room==='pantry'&&focusedGrocery&&focusedItem&&<section className="modal-backdrop"><section className="dialog small" role="dialog" aria-label="Saved grocery item" tabIndex={-1} data-tello-focused-grocery={focusedItem.id}><button className="close" onClick={()=>setFocusedGrocery(null)} aria-label="Close item"><X /></button><p className="eyebrow">SAVED PANTRY ITEM</p><h2>{focusedItem.name}</h2><p>{formatAmount(focusedItem.amount)} {focusedItem.unit}</p><p>{focusedItem.location||'Unassigned'}</p><p>{focusedItem.expiresAt?'Expiration '+focusedItem.expiresAt:'No recorded expiration date'}</p><button className="button full" onClick={()=>setFocusedGrocery(null)}>Back to pantry</button></section></section>}
        {room === 'pantry' && <Pantry pantry={pantry} sharedDraft={sharedDraft} waitingListFocus={focusedSection?.request.focusSection==='needs_location'?focusedSection.request.id:undefined} onConfirm={async () => { if(connection==='checking'||connection==='locked')throw Error('Wait for household connection before confirming. Your edits are saved.'); const result=await sharedDraft.confirm(revisionRef.current); if(result.local) setPantry(result.pantry); else {applyRemoteState(result);setConnection('online')} }} recipes={recipes} members={members} onDetail={setDetail} onAdd={recipe => { setSelectedRecipe(recipe.id); setAddTarget({ day: 0, kind: 'Dinner' }) }} onAddMissing={(recipe, missing) => { const names = new Set(manualItems.map(item => item.name.toLowerCase())); const additions = missing.filter(item => !names.has(item.name.toLowerCase())).map(item => ({ ...item, id: crypto.randomUUID(), checked: false, source: 'manual' as const })); setManualItems(current => [...current, ...additions]); notify(`${additions.length} missing ${additions.length === 1 ? 'item' : 'items'} added to the list`) }} notify={notify}
          onExpired={items => items.forEach(item => logHistory('pantry_expired', { name: item.name, category: categoryFor(item.name), location: item.location || null, zone: locationZoneOf(item.location) || null, amount: item.amount, unit: item.unit }))}
          onUsed={items => items.forEach(item => logHistory('pantry_used', { name: item.name, category: categoryFor(item.name), location: item.location || null, zone: locationZoneOf(item.location) || null, amount: item.amount, unit: item.unit }))} />}
        {room === 'shopping' && <Shopping items={groceries} planCount={plannedGroceries.length} setChecks={setGroceryChecks} manualItems={manualItems} setManualItems={setManualItems} setStoreOverrides={setStoreOverrides} notify={notify}
          onPurchase={(item, price) => logHistory('grocery_purchased', { name: item.name, category: item.category, store: item.store || 'Walmart', amount: item.amount, unit: item.unit, source: item.source, price })} />}
        {room === 'household' && <Household members={members} setMembers={setMembers} preferences={preferences} setPreferences={setPreferences} connection={connection} installPrompt={installPrompt} installed={installed} onInstall={async () => { if (!installPrompt) return; await installPrompt.prompt(); const choice = await installPrompt.userChoice; if (choice.outcome === 'accepted') setInstalled(true); setInstallPrompt(null) }} notify={notify} />}
        {room === 'insights' && <Suspense fallback={<p className="muted">Loading insights…</p>}><Insights history={history} recipes={recipes} /></Suspense>}
      </main>

      <nav className="bottom-nav" aria-label="Main rooms">
        {(Object.entries(roomInfo) as [Room, typeof roomInfo[Room]][]).map(([key, item]) => {
          const Icon = item.icon
          return <button key={key} className={room === key ? 'active' : ''} onClick={() => nav(key)}><Icon size={21} /><span>{item.label.replace('The ', '').replace('Recipe ', '').replace('Enchanted ', '').replace('Kitchen ', '').replace('Household ', '')}</span></button>
        })}
      </nav>

      {addTarget && <AddMealDialog target={addTarget} recipes={recipes} members={members} selectedRecipe={selectedRecipe} setSelectedRecipe={setSelectedRecipe} selectedDiners={selectedDiners} setSelectedDiners={setSelectedDiners} onClose={() => setAddTarget(null)} onAdd={addMeal} />}
      {detail && <RecipeDetail recipe={detail} pantry={pantry} onClose={() => setDetail(null)} onAdd={() => { setSelectedRecipe(detail.id); setDetail(null); setAddTarget({ day: 0, kind: 'Dinner' }) }} onUpdate={patch => updateRecipe(detail.id, patch)} onCooked={() => markCooked(detail)} />}
      {toast && <div className="toast" role="status"><Check size={17} /> {toast.text}</div>}
      {connection === 'locked' && <LoginDialog onAuthenticated={loadRemoteState} />}
    </div>
  )
}

function WeekPicker({ offset, onChange }: { offset: number; onChange: (n: number) => void }) {
  const base = new Date(); base.setDate(base.getDate() - ((base.getDay() + 6) % 7) + offset * 7)
  const end = new Date(base); end.setDate(end.getDate() + 6)
  const label = offset === 0 ? 'This week' : offset === 1 ? 'Next week' : `${base.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}–${end.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
  return <div className="week-picker"><button onClick={() => onChange(offset - 1)} aria-label="Previous week"><ChevronLeft size={18} /></button><span><b>{label}</b><small>{base.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – {end.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</small></span><button onClick={() => onChange(offset + 1)} aria-label="Next week"><ChevronRight size={18} /></button></div>
}

function Hearth({ slots, recipes, members, onAdd, onDetail, onRemove, onLeftovers, onMove, onCooked, onBuildWeek, onShopping, groceryCount }: { slots: MealSlot[]; recipes: Recipe[]; members: Member[]; onAdd: (day: number, kind: MealKind) => void; onDetail: (recipe: Recipe) => void; onRemove: (id: string) => void; onLeftovers: (slot: MealSlot, servings: number) => void; onMove: (slot: MealSlot, direction: number) => void; onCooked: (recipe: Recipe, slot?: MealSlot) => void; onBuildWeek: () => void; onShopping: () => void; groceryCount: number }) {
  const [leftoverSlot, setLeftoverSlot] = useState<MealSlot | null>(null)
  const [remaining, setRemaining] = useState(2)
  return <>
    <div className="hearth-summary card"><div className="sigil"><CalendarDays /></div><div><b>{slots.length} {slots.length === 1 ? 'meal is' : 'meals are'} warming the week</b><span>Build my week fills open dinners without replacing anything you chose.</span></div><div className="summary-actions"><button className="button" onClick={onBuildWeek}><WandSparkles size={18} /> Build my week</button><button className="button gold" onClick={onShopping}><ShoppingBasket size={18} /> {groceryCount} to gather</button></div></div>
    <div className="calendar-grid">
      {days.map((day, dayIndex) => <article className={`day-card ${dayIndex === ((new Date().getDay() + 6) % 7) ? 'today' : ''}`} key={day}>
        <header><span>{day}</span>{dayIndex === ((new Date().getDay() + 6) % 7) && <em>Today</em>}</header>
        {mealKinds.map(kind => {
          const slot = slots.find(s => s.day === dayIndex && s.kind === kind)
          const recipe = slot && recipes.find(r => r.id === slot.recipeId)
          return <div className={`meal-slot ${slot ? 'filled' : ''}`} key={kind}>
            <span className="meal-kind">{kind}</span>
            {!slot || !recipe ? <button className="empty-slot" onClick={() => onAdd(dayIndex, kind)}><Plus size={16} /> Add meal</button> : <>
              <button className="meal-main" onClick={() => onDetail(recipe)}><i style={{ background: recipe.color }} /><span><b>{recipe.title}</b><small><Clock3 size={13} /> {recipe.minutes} min · {slot.servings} servings</small></span></button>
              <div className="meal-footer"><div className="avatar-stack">{slot.diners.slice(0, 4).map(id => { const m = members.find(x => x.id === id); return m ? <span key={id} style={{ background: m.color }}>{m.initials}</span> : null })}{slot.diners.length > 4 && <span>+{slot.diners.length - 4}</span>}</div><details><summary aria-label="Meal actions"><MoreHorizontal size={18} /></summary><div className="action-menu"><button onClick={() => onDetail(recipe)}>View recipe</button><button onClick={() => onCooked(recipe, slot)}>Mark cooked</button><button onClick={() => onAdd(dayIndex, kind)}>Change meal</button><button disabled={dayIndex === 0} onClick={() => onMove(slot, -1)}>Move one day earlier</button><button disabled={dayIndex === 6} onClick={() => onMove(slot, 1)}>Move one day later</button><button onClick={() => { setLeftoverSlot(slot); setRemaining(2) }}>Save leftovers</button><button className="danger" onClick={() => onRemove(slot.id)}>Remove meal</button></div></details></div>
            </>}
          </div>
        })}
      </article>)}
    </div>
    {leftoverSlot && <div className="modal-backdrop"><div className="dialog small"><button className="close" onClick={() => setLeftoverSlot(null)}><X /></button><div className="dialog-icon"><PackageCheck /></div><p className="eyebrow">Manual leftovers</p><h2>How much was saved?</h2><p className="muted">Leftovers won’t add ingredients to the grocery list a second time.</p><label>Remaining servings<input type="number" min="1" max="12" value={remaining} onChange={e => setRemaining(Number(e.target.value))} /></label><button className="button gold full" onClick={() => { onLeftovers(leftoverSlot, remaining); setLeftoverSlot(null) }}>Place leftovers tomorrow</button></div></div>}
  </>
}

function Recipes({ recipes, setRecipes, members, preferences, pantry, onDetail, onAdd, notify }: { recipes: Recipe[]; setRecipes: (value: Recipe[] | ((r: Recipe[]) => Recipe[])) => void; members: Member[]; preferences: Record<string, unknown>; pantry: PantryItem[]; onDetail: (r: Recipe) => void; onAdd: (r: Recipe) => void; notify: (s: string) => void }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('All')
  const [manualOpen, setManualOpen] = useState(false)
  const [sourceResults, setSourceResults] = useState<Recipe[]>([])
  const [searching, setSearching] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [searchMessage, setSearchMessage] = useState('Search the internet by meal name, then save anything you like to your household shelf.')
  const filtered = recipes.filter(r => (filter === 'All' || (filter === 'Favorites' ? r.favorite : filter === 'Recently cooked' ? r.cookedCount : r.minutes <= 30)) && `${r.title} ${r.cuisine}`.toLowerCase().includes(query.toLowerCase())).sort((a, b) => filter === 'Recently cooked' ? (b.lastCookedAt || '').localeCompare(a.lastCookedAt || '') : 0)

  const searchSources = async () => {
    if (query.trim().length < 2) { setSearchMessage('Type at least two letters to search the internet.'); return }
    setSearching(true)
    try {
      const response = await householdFetch(`/api/recipes/search?q=${encodeURIComponent(query.trim())}`, { credentials: 'same-origin' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Search failed')
      const mapped = data.recipes as Recipe[]
      setSourceResults(mapped)
      setSearchMessage(mapped.length ? `${mapped.length} internet ${mapped.length === 1 ? 'recipe' : 'recipes'} found through TheMealDB.` : `No internet recipes found for “${query.trim()}”. Try a simpler meal name.`)
    } catch (error) { setSearchMessage(error instanceof Error ? error.message : 'Internet search is unavailable right now'); notify('Internet recipe search is unavailable right now') } finally { setSearching(false) }
  }

  const saveSource = (recipe: Recipe) => setRecipes(all => all.some(item => item.id === recipe.id) ? all : [...all, recipe])

  const createWithAi = async () => {
    if (query.trim().length < 3) { setSearchMessage('Describe the meal you want in at least three characters.'); return }
    setGenerating(true)
    try {
      const allergies = members.map(member => member.allergies).filter(Boolean).join(', ') || 'none listed'
      const onHand = pantry.filter(item => item.confirmed)
      const pantrySummary = onHand.length
        ? onHand.map(item => `${item.name} (${item.fullness ? fullnessLabels[item.fullness] : `${item.amount} ${item.unit}`}${item.expiresAt ? `, expires ${item.expiresAt}` : ''})`).join('; ')
        : 'none confirmed yet'
      const household = `${members.filter(member => member.kind === 'human').length} people; allergies: ${allergies}; preferred cuisine: ${String(preferences.cuisine || 'flexible')}; cooking limit: ${String(preferences.cookingLimit || 45)} minutes; budget: ${String(preferences.budget || 'balanced')}; pantry on hand: ${pantrySummary}`
      const response = await householdFetch('/api/recipes/generate', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: query.trim(), household }) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'AI recipe creation failed')
      setSourceResults([data.recipe as Recipe])
      setSearchMessage('AI recipe created. Review it, then choose Save & view or add it to the calendar.')
    } catch (error) { setSearchMessage(error instanceof Error ? error.message : 'AI recipe creation is unavailable'); notify('AI recipe creation needs attention') } finally { setGenerating(false) }
  }

  return <>
    <div className="library-hero">
      <img src="/assets/cottage-kitchen.png" alt="Copper pot, bread, vegetables, and herbs in a candlelit cottage kitchen" />
      <div className="library-overlay"><span className="source-badge"><Leaf size={15} /> {recipes.length} saved {recipes.length === 1 ? 'recipe' : 'recipes'}</span><h2>A shelf that grows with your household</h2><p>Search, create, rate, and keep the meals worth making again.</p></div>
    </div>
    <div className="toolbar"><label className="search-field"><Search size={19} /><input value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => e.key === 'Enter' && searchSources()} placeholder="Try chicken, curry, or describe a new meal" /></label><button className="button" disabled={searching || generating} onClick={searchSources}>{searching ? 'Searching…' : 'Search internet'}</button><button className="button ai-button" disabled={searching || generating} onClick={createWithAi}><WandSparkles size={18} />{generating ? 'Creating…' : 'Create with AI'}</button><button className="button gold" onClick={() => setManualOpen(true)}><Plus size={18} /> Family recipe</button></div>
    <div className="filter-row">{['All', 'Favorites', 'Under 30 min', 'Recently cooked'].map(f => <button className={filter === f ? 'active' : ''} onClick={() => setFilter(f)} key={f}>{f}</button>)}<span className="filter-note"><Settings2 size={15} /> Household-aware suggestions</span></div>
    <div className="notice secure"><Sparkles size={18} /><span><b>Search or create without leaving the app.</b> {searchMessage} AI drafts are sent to Claude only when you press Create with AI; always check ingredients and labels for allergies.</span></div>
    <div className="recipe-grid">{[...filtered, ...sourceResults.filter(result => !filtered.some(recipe => recipe.id === result.id))].map(recipe => { const isNewSource = sourceResults.some(result => result.id === recipe.id) && !recipes.some(item => item.id === recipe.id); return <article className="recipe-card" key={recipe.id}>
      <button className={`heart ${recipe.favorite ? 'active' : ''}`} aria-label={recipe.favorite ? 'Remove favorite' : 'Add favorite'} onClick={() => isNewSource ? (saveSource({ ...recipe, favorite: true }), notify('Internet recipe saved to the shelf')) : setRecipes(all => all.map(r => r.id === recipe.id ? { ...r, favorite: !r.favorite } : r))}><Heart size={18} fill={recipe.favorite ? 'currentColor' : 'none'} /></button>
      <div className={`recipe-art ${recipe.imageUrl ? 'has-photo' : ''}`} style={{ background: `linear-gradient(135deg, ${recipe.color}, #253a31)` }}>{recipe.imageUrl ? <img src={recipe.imageUrl} alt={recipe.title} /> : <><span>{recipe.title.split(' ').slice(0, 2).map(w => w[0]).join('')}</span><i /></>}</div>
      <div className="recipe-body"><div className="recipe-meta"><span>{recipe.sourceType}</span><span><Clock3 size={13} /> {recipe.minutes} min</span><span>{recipe.cost}</span>{Boolean(recipe.rating) && <span><Star size={12} fill="currentColor" /> {recipe.rating}</span>}</div><h3>{recipe.title}</h3><p>{recipe.description}</p>{Boolean(recipe.cookedCount) && <small className="cooked-note">Cooked {recipe.cookedCount} {recipe.cookedCount === 1 ? 'time' : 'times'}{recipe.lastCookedAt ? ` · ${new Date(recipe.lastCookedAt).toLocaleDateString()}` : ''}</small>}<div className="recipe-actions"><button onClick={() => { if (isNewSource) { saveSource(recipe); notify('Recipe saved to the shelf') }; onDetail(recipe) }}>{isNewSource ? 'Save & view' : 'View recipe'}</button><button className="icon-action" onClick={() => { if (isNewSource) saveSource(recipe); onAdd(recipe) }} aria-label={`Add ${recipe.title} to calendar`}><CalendarDays size={18} /></button></div></div>
    </article> })}</div>
    {manualOpen && <ManualRecipeDialog onClose={() => setManualOpen(false)} onSave={recipe => { setRecipes(r => [...r, recipe]); setManualOpen(false); notify('Family recipe added to the shelf') }} />}
  </>
}

function Pantry({ pantry, sharedDraft, waitingListFocus, onConfirm, recipes, members, onDetail, onAdd, onAddMissing, notify, onExpired, onUsed }: { pantry: PantryItem[]; sharedDraft: ReturnType<typeof usePantryDraft>; waitingListFocus?:number; onConfirm: () => Promise<void>; recipes: Recipe[]; members: Member[]; onDetail: (recipe: Recipe) => void; onAdd: (recipe: Recipe) => void; onAddMissing: (recipe: Recipe, missing: Recipe['ingredients']) => void; notify: (s: string) => void; onExpired: (items: PantryItem[]) => void; onUsed: (items: PantryItem[]) => void }) {
  const {draft,setDraft}=sharedDraft
  const [bulkIds,setBulkIds]=useState<string[]>([])
  const [bulkLocation,setBulkLocation]=useState('Fridge Shelf 1')
  const [confirming,setConfirming]=useState(false)
  const expiredLoggedRef = useRef<Set<string>>(new Set())
  const [entry, setEntry] = useState('')
  const [search, setSearch] = useState('')
  useEffect(()=>{if(waitingListFocus!==undefined)setSearch('')},[waitingListFocus])
  const [scanning, setScanning] = useState(false)
  const [scanningBarcode, setScanningBarcode] = useState(false)
  const [scanningReceipt, setScanningReceipt] = useState(false)
  const [editingItem, setEditingItem] = useState<PantryItem | null>(null)
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set())
  const toggleGroup = (label: string) => setOpenGroups(current => { const next = new Set(current); if (next.has(label)) next.delete(label); else next.add(label); return next })
  const [browseZone, setBrowseZone] = useState<LocationZone | null>(null)
  const [browseLocation, setBrowseLocation] = useState<string | null>(null)
  const [placingItemId, setPlacingItemId] = useState<string | null>(null)
  const [drag, setDrag] = useState<{ id: string; name: string; x: number; y: number; anchorX: number; anchorY: number } | null>(null)
  const matches = matchRecipesToPantry(recipes, draft, members).filter(match => !match.conflict).slice(0, 3)
  const isDirty = JSON.stringify(draft) !== JSON.stringify(pantry)
  const expiredCount = draft.filter(item => isExpired(item)).length
  const addFromBarcode = (name: string) => setDraft(current => [...current, parsePantryEntry(name)])
  const saveItemDetails = (id: string, patch: Partial<PantryItem>) => setDraft(all => all.map(x => x.id === id ? { ...x, ...patch } : x))
  const clearExpired = () => {
    const expired = draft.filter(item => isExpired(item))
    expired.forEach(item => expiredLoggedRef.current.add(item.id))
    onExpired(expired)
    setDraft(all => all.filter(item => !isExpired(item)))
    notify('Expired items removed from the draft')
  }
  const updateItem = (id: string, patch: Partial<PantryItem>) => setDraft(all => all.map(x => x.id === id ? { ...x, ...patch } : x))
  const deleteItem = (id: string) => setDraft(all => all.filter(x => x.id !== id))
  const addText = () => {
    const parts = entry.split(',').map(x => x.trim()).filter(Boolean)
    setDraft(current => [...current, ...parts.map(parsePantryEntry)]); setEntry('')
  }
  const photoDraft = () => {
    setScanning(true); window.setTimeout(() => { setDraft(current => [...current, { id: crypto.randomUUID(), name: 'yellow onion', amount: 2, unit: 'each', confirmed: false, fullness: 'full' }, { id: crypto.randomUUID(), name: 'eggs', amount: 8, unit: 'each', confirmed: false, fullness: 'full' }, { id: crypto.randomUUID(), name: 'cheddar', amount: 6, unit: 'oz', confirmed: false, fullness: 'full' }]); setScanning(false); notify('Demo draft is ready for your review') }, 1100)
  }
  const scanReceipt = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setScanningReceipt(true)
    try {
      const { data, mediaType } = await compressImageForUpload(file)
      const response = await householdFetch('/api/pantry/scan-receipt', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: data, mediaType }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not read that receipt')
      const items = (result.items || []) as { name: string; amount?: number; unit?: string }[]
      if (!items.length) { notify('No items found on that receipt — try a clearer photo'); return }
      setDraft(current => [...current, ...items.map(item => ({ id: crypto.randomUUID(), name: item.name, amount: item.amount ?? 1, unit: item.unit || 'each', confirmed: false, fullness: 'full' as const }))])
      notify(`Found ${items.length} item${items.length === 1 ? '' : 's'} — check them off below and tap Confirm snapshot`)
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not read that receipt')
    } finally {
      setScanningReceipt(false)
    }
  }

  const openZone = (z: LocationZone) => { setBrowseZone(z); setBrowseLocation(pantryLocationsByZone[z].length === 1 ? pantryLocationsByZone[z][0] : null) }
  const closeBrowser = () => { setBrowseZone(null); setBrowseLocation(null); setPlacingItemId(null) }
  const pickLocation = (loc: string) => {
    if (placingItemId) { updateItem(placingItemId, { location: loc }); notify(`Moved to ${loc}`); closeBrowser() }
    else setBrowseLocation(loc)
  }
  const startDrag = (item: PantryItem, x: number, y: number) => setDrag({ id: item.id, name: item.name, x, y, anchorX: x, anchorY: y })
  const moveDrag = (x: number, y: number) => setDrag(current => current ? { ...current, x, y } : current)
  const endDrag = (x: number, y: number) => {
    setDrag(current => {
      if (!current) return null
      const zoneAttr = (document.elementFromPoint(x, y)?.closest('[data-zone]') as HTMLElement | null)?.dataset.zone as LocationZone | undefined
      if (zoneAttr) {
        const locs = pantryLocationsByZone[zoneAttr]
        if (locs.length === 1) { updateItem(current.id, { location: locs[0] }); notify(`Moved to ${locs[0]}`) }
        else { setPlacingItemId(current.id); openZone(zoneAttr) }
      }
      return null
    })
  }

  const term = search.trim().toLowerCase()
  const visible = draft.filter(item => !term || item.name.toLowerCase().includes(term) || (item.location || '').toLowerCase().includes(term))
  const expiringSoon = visible.filter(item => isExpiringSoon(item)).sort((a, b) => (daysUntilExpiration(a) ?? 0) - (daysUntilExpiration(b) ?? 0))
  const needsLocation = visible.filter(item => !item.confirmed || !item.location)
  const groups: { label: string; color?: string; items: PantryItem[] }[] = locationZones.map(zone => ({ label: zone, color: locationZoneColors[zone], items: visible.filter(item => item.confirmed && locationZoneOf(item.location) === zone) })).filter(group => group.items.length)

  const renderRow = (item: PantryItem) => <PantryRow key={item.id} item={item}
    onToggleConfirmed={() => updateItem(item.id, { confirmed: !item.confirmed })}
    onChangeName={name => updateItem(item.id, { name })}
    onChangeAmount={amount => updateItem(item.id, { amount })}
    onChangeUnit={unit => updateItem(item.id, { unit })}
    onEdit={() => setEditingItem(item)}
    onDragStart={(x, y) => startDrag(item, x, y)}
    onDragMove={moveDrag}
    onDragEnd={endDrag} />

  return <><section className="tonight-panel"><div className="section-title"><div><p className="eyebrow">What can I cook tonight?</p><h2>Your closest pantry matches</h2></div><span>Allergy conflicts are left out</span></div><div className="match-grid">{matches.map(match => <article className="match-card" key={match.recipe.id}><div className="match-score"><span style={{ '--match': `${match.percent * 3.6}deg` } as CSSProperties}><b>{match.percent}%</b></span></div><div><h3>{match.recipe.title}</h3><p>{match.matched} of {match.total} ingredients on hand · {match.recipe.minutes} min</p><small>{match.missing.length ? `Missing: ${match.missing.slice(0, 3).map(item => item.name).join(', ')}${match.missing.length > 3 ? '…' : ''}` : 'Ready to cook now'}</small></div><div className="match-actions"><button onClick={() => onDetail(match.recipe)}>View</button><button onClick={() => onAdd(match.recipe)}>Plan it</button>{Boolean(match.missing.length) && <button onClick={() => onAddMissing(match.recipe, match.missing)}>Add missing</button>}</div></article>)}</div></section><div className="pantry-layout"><section className="scan-panel card"><div><p className="eyebrow">Browse your kitchen</p><h2>Tap a spot to see what's there — or drag an item onto one</h2></div><LocationBrowser draft={draft} zone={browseZone} location={browseLocation} placingItemId={placingItemId} dragActive={Boolean(drag)} onOpenZone={openZone} onPickLocation={pickLocation} onBackToZone={() => setBrowseLocation(null)} onClose={closeBrowser} renderRow={renderRow} /><div className="scan-copy"><div className="dialog-icon"><Camera /></div><h2>Take a fresh look</h2><p>Photograph a shelf or enter what you have. New scans are saved immediately in your waiting list, before you confirm them.</p><label className={`upload-button ${scanning ? 'scanning' : ''}`}><Camera size={19} />{scanning ? 'Reading the shelf…' : 'Choose a pantry photo'}<input type="file" accept="image/*" capture="environment" onChange={photoDraft} /></label><small>Demo mode suggests sample items. Images are not uploaded or retained.</small><button className="button" onClick={() => setScanningBarcode(true)}><ScanBarcode size={18} /> Scan a barcode</button><label className={`upload-button ${scanningReceipt ? 'scanning' : ''}`}><Receipt size={19} />{scanningReceipt ? 'Reading receipt…' : 'Scan a receipt'}<input type="file" accept="image/*" onChange={scanReceipt} disabled={scanningReceipt} /></label><small>Works for a paper receipt or a screenshot of an online order — unlike the demo above, this one really reads the photo and adds items to the draft below.</small></div></section>
    {scanningBarcode && <Suspense fallback={<div className="modal-backdrop"><div className="dialog small barcode-dialog"><p className="muted">Loading scanner…</p></div></div>}><BarcodeScannerDialog onClose={() => setScanningBarcode(false)} onAdd={addFromBarcode} /></Suspense>}
    <section className="inventory-panel"><div className="section-title"><div><p className="eyebrow">Active shopping cycle</p><h2>Confirm what’s available</h2><small className="pantry-hint">Add, edit, or remove items freely below — your waiting list saves automatically. Tap <b>Confirm snapshot</b> to update official pantry inventory. Tap the note icon on an item to set a location, expiration date, or how full it is — or drag the grip handle onto a spot in "Browse your kitchen" above.</small></div><span>{draft.filter(i => i.confirmed).length} confirmed</span></div>
      {expiredCount > 0 && <div className="notice expired-banner"><AlertTriangle size={18} /><span><b>{expiredCount} {expiredCount === 1 ? 'item has' : 'items have'} expired.</b> They're marked red below.</span><button className="button" onClick={clearExpired}>Clear expired</button></div>}
      {expiringSoon.length > 0 && <div className="pantry-group expiring-soon-group">
        <h3 className="pantry-group-title expiring-soon-title"><AlertTriangle size={16} />Expiring Soon<span>{expiringSoon.length}</span></h3>
        <div className="inventory-list">{expiringSoon.map(renderRow)}</div>
      </div>}
      <div className="notice secure" role="status"><b>{sharedDraft.status}</b>{sharedDraft.conflicts.length>0&&<><button className="button" onClick={()=>sharedDraft.resolve(true)}>Keep my edits</button><button className="button" onClick={()=>sharedDraft.resolve(false)}>Use shared edits</button></>}</div>
      <section className="card" tabIndex={-1} data-tello-section="needs_location" aria-label="Unassigned location list" style={{padding:'12px',margin:'12px 0',scrollMarginTop:16}}><h3>Unassigned location list</h3><p className="muted">New groceries and existing items without a shelf. Select items and choose a shelf to put them away.</p>{needsLocation.length===0?<p className="muted">{term?'No matching groceries need a location.':'No groceries need a location.'}</p>:<>{needsLocation.map(i=><label key={i.id} style={{display:'flex',alignItems:'center',gap:8,margin:'6px 0'}}><input type="checkbox" checked={bulkIds.includes(i.id)} onChange={e=>setBulkIds(prev=>e.target.checked?[...prev,i.id]:prev.filter(id=>id!==i.id))}/>{i.name} · {i.amount} {i.unit}</label>)}<label>Move selected to<select value={bulkLocation} onChange={e=>setBulkLocation(e.target.value)}>{allowedLocations.map(loc=><option key={loc}>{loc}</option>)}</select></label><button className="button gold" disabled={!bulkIds.length} onClick={()=>{try{setDraft(prev=>bulkPutAway(prev,bulkIds,bulkLocation));setBulkIds([]);notify('Selected groceries moved and checked')}catch{notify('Some selected groceries changed; review and try again')}}}>Put away {bulkIds.length} selected</button><button className="button" aria-expanded={!!term||openGroups.has('Unassigned location list')} onClick={()=>toggleGroup('Unassigned location list')}>Edit items in this list</button>{(!!term||openGroups.has('Unassigned location list'))&&<div className="inventory-list">{needsLocation.map(renderRow)}</div>}</>}</section>
      <div className="quick-entry"><input value={entry} onChange={e => setEntry(e.target.value)} onKeyDown={e => e.key === 'Enter' && addText()} placeholder="Try: rice, 2 onions, 1½ cups broth" /><button onClick={addText}><Plus /></button></div>
      <label className="search-field pantry-search"><Search size={18} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search this pantry by name or location" /></label>
      {groups.map(group => { const isOpen = term ? true : openGroups.has(group.label); return <div className="pantry-group" key={group.label}>
        <button className="pantry-group-title" style={group.color ? { color: group.color } : undefined} onClick={() => toggleGroup(group.label)} aria-expanded={isOpen}>
          <ChevronRight size={16} className={`group-chevron ${isOpen ? 'open' : ''}`.trim()} />{group.label}<span>{group.items.length}</span>
        </button>
        {isOpen && <div className="inventory-list">{group.items.map(renderRow)}</div>}
      </div> })}
      {!visible.length && <p className="muted">No pantry items match “{search}”.</p>}
      <div className="sticky-confirm"><p><b>Waiting items save automatically.</b><span>{isDirty ? 'Confirm checked items to update your official pantry. Unchecked new items stay waiting.' : 'Your pantry is up to date.'}</span></p><button className={`button gold ${isDirty ? 'pulse' : ''}`} disabled={confirming} onClick={async () => {
        setConfirming(true)
        const confirmed = draft.filter(i => i.confirmed)
        const confirmedIds = new Set(confirmed.map(i => i.id))
        const used = pantry.filter(old => !confirmedIds.has(old.id) && !expiredLoggedRef.current.has(old.id))
        try { await onConfirm(); if (used.length) onUsed(used); expiredLoggedRef.current=new Set(); notify('Pantry snapshot confirmed'); } catch(e){notify(e instanceof Error?e.message:'Could not confirm. Your draft is saved.')} finally {setConfirming(false)}
      }}><WandSparkles size={18} /> {confirming?'Confirming…':'Confirm snapshot'}</button></div></section></div>
    {editingItem && <PantryItemDialog item={editingItem} onSave={patch => saveItemDetails(editingItem.id, patch)} onDelete={() => { deleteItem(editingItem.id); setEditingItem(null) }} onClose={() => setEditingItem(null)} />}
    {drag && <div className="drag-ghost" style={{ left: drag.x, top: drag.y }}><GripVertical size={14} />{drag.name}</div>}
    {drag && <QuickZoneMenu x={drag.anchorX} y={drag.anchorY} />}</>
}

function LocationBrowser({ draft, zone, location, placingItemId, dragActive, onOpenZone, onPickLocation, onBackToZone, onClose, renderRow }: {
  draft: PantryItem[]; zone: LocationZone | null; location: string | null; placingItemId: string | null; dragActive: boolean
  onOpenZone: (zone: LocationZone) => void; onPickLocation: (location: string) => void; onBackToZone: () => void; onClose: () => void
  renderRow: (item: PantryItem) => ReactElement
}) {
  const countAt = (loc: string) => draft.filter(item => item.location === loc).length
  const countIn = (z: LocationZone) => draft.filter(item => locationZoneOf(item.location) === z).length
  const itemsHere = location ? draft.filter(item => item.location === location) : []
  const placingName = placingItemId ? draft.find(item => item.id === placingItemId)?.name : null

  return <>
    <div className="zone-grid">{locationZones.map(z => { const Icon = zoneIcons[z]; const count = countIn(z); return (
      <button key={z} data-zone={z} className={`zone-tile ${dragActive ? 'drag-active' : ''}`.trim()} style={{ '--zone-color': locationZoneColors[z] } as CSSProperties} onClick={() => onOpenZone(z)}>
        <Icon size={22} /><b>{z}</b><span>{count} {count === 1 ? 'item' : 'items'}</span>
      </button>
    ) })}</div>

    {zone && !location && <div className="modal-backdrop"><div className="dialog small">
      <button className="close" onClick={onClose}><X /></button>
      <p className="eyebrow">{zone}</p><h2>Pick a spot</h2>
      {placingName && <p className="placing-note">Placing <b>{placingName}</b> — tap where it goes.</p>}
      <div className="location-grid">{pantryLocationsByZone[zone].map(loc => <button key={loc} className="location-tile" style={{ '--zone-color': locationZoneColors[zone] } as CSSProperties} onClick={() => onPickLocation(loc)}>
        <span>{loc.replace(zone, '').trim() || loc}</span><small>{countAt(loc)} {countAt(loc) === 1 ? 'item' : 'items'}</small>
      </button>)}</div>
    </div></div>}

    {zone && location && !placingItemId && <div className="modal-backdrop"><div className="dialog location-items-dialog">
      <button className="close" onClick={onClose}><X /></button>
      <p className="eyebrow">{zone}</p><h2>{location}</h2>
      <div className="inventory-list">
        {itemsHere.map(renderRow)}
        {!itemsHere.length && <p className="muted">Nothing set to “{location}” yet — open an item's details and set its location here, or drag one in.</p>}
      </div>
      {pantryLocationsByZone[zone].length > 1 && <button className="button full" onClick={onBackToZone}>Back to {zone}</button>}
    </div></div>}
  </>
}

function QuickZoneMenu({ x, y }: { x: number; y: number }) {
  const w = 252, h = 184, margin = 10
  const left = Math.min(Math.max(x - w / 2, margin), window.innerWidth - w - margin)
  const above = y - h - 18 > margin
  const top = above ? y - h - 18 : Math.min(y + 18, window.innerHeight - h - margin)
  return <div className="quick-zone-menu" style={{ left, top, width: w }}>
    <p className="quick-zone-hint">Drag onto a spot</p>
    <div className="quick-zone-grid">{locationZones.map(z => { const Icon = zoneIcons[z]; return (
      <div key={z} data-zone={z} className="quick-zone-btn" style={{ '--zone-color': locationZoneColors[z] } as CSSProperties}>
        <Icon size={17} /><span>{z}</span>
      </div>
    ) })}</div>
  </div>
}

function PantryRow({ item, onToggleConfirmed, onChangeName, onChangeAmount, onChangeUnit, onEdit, onDragStart, onDragMove, onDragEnd }: {
  item: PantryItem; onToggleConfirmed: () => void; onChangeName: (name: string) => void; onChangeAmount: (amount: number) => void
  onChangeUnit: (unit: string) => void; onEdit: () => void
  onDragStart: (x: number, y: number) => void; onDragMove: (x: number, y: number) => void; onDragEnd: (x: number, y: number) => void
}) {
  const expired = isExpired(item)
  const soon = !expired && isExpiringSoon(item)
  const color = locationColor(item.location)
  const nameRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = nameRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [item.name])
  return <div className={`${item.confirmed ? 'confirmed' : ''} ${expired ? 'expired' : ''}`.trim()} style={color ? { borderLeftColor: color, borderLeftWidth: 4 } : undefined}>
    <div className="pantry-item-row">
      <div className="pantry-item-top">
        <button className="grip-handle" aria-label={`Move ${item.name} to a location`}
          onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); onDragStart(e.clientX, e.clientY) }}
          onPointerMove={e => onDragMove(e.clientX, e.clientY)}
          onPointerUp={e => onDragEnd(e.clientX, e.clientY)}
          onPointerCancel={e => onDragEnd(e.clientX, e.clientY)}><GripVertical size={16} /></button>
        <button className="check-button" onClick={onToggleConfirmed}>{item.confirmed && <Check size={15} />}</button>
        <textarea ref={nameRef} className="item-name" rows={1} value={item.name} onChange={e => onChangeName(e.target.value)} />
      </div>
      <div className="pantry-item-bottom">
        <input className="qty" type="number" value={item.amount} min="0" step="0.125" onChange={e => onChangeAmount(Number(e.target.value))} />
        <select value={item.unit} onChange={e => onChangeUnit(e.target.value)}>{Array.from(new Set(['each','cup','tbsp','tsp','can','oz','lb','clove','package','bag','packet','carton','bottle','jar','box','gallon',item.unit])).map(unit => <option key={unit} value={unit}>{unit}</option>)}</select>
        <button className="plain-icon" aria-label={`Details for ${item.name}`} onClick={onEdit}><NotebookPen size={16} /></button>
      </div>
    </div>
    {(item.fullness || item.expiresAt || item.note || item.location) && <div className="pantry-item-meta">
      {item.location && <span className="pantry-badge location-badge" style={color ? { borderColor: color, color } : undefined}>{item.location}</span>}
      {item.fullness && <span className="pantry-badge">{fullnessLabels[item.fullness]}</span>}
      {item.expiresAt && <span className={`pantry-badge ${expired ? 'expired' : soon ? 'soon' : ''}`.trim()}>{(expired || soon) && <AlertTriangle size={12} />} {expired ? 'Expired' : 'Exp'} {item.expiresAt}</span>}
      {item.note && <span className="pantry-badge">{item.note}</span>}
    </div>}
  </div>
}

function PantryItemDialog({ item, onSave, onDelete, onClose }: { item: PantryItem; onSave: (patch: Partial<PantryItem>) => void; onDelete: () => void; onClose: () => void }) {
  const [expiresAt, setExpiresAt] = useState(item.expiresAt || '')
  const [fullness, setFullness] = useState<string>(item.fullness || '')
  const [location, setLocation] = useState(item.location || '')
  const [note, setNote] = useState(item.note || '')
  const save = () => { onSave({ expiresAt: expiresAt || undefined, fullness: (fullness || undefined) as PantryItem['fullness'], location: location || undefined, note: note.trim() || undefined }); onClose() }
  const remove = () => { if (window.confirm(`Remove ${item.name} from your pantry draft?`)) onDelete() }
  return <div className="modal-backdrop"><div className="dialog small">
    <button className="close" onClick={onClose}><X /></button>
    <div className="dialog-icon"><NotebookPen /></div>
    <p className="eyebrow">Pantry item</p>
    <h2>{item.name}</h2>
    <label>Location<select value={location} onChange={e => setLocation(e.target.value)}><option value="">Not specified</option>{locationZones.map(zone => <optgroup key={zone} label={zone}>{pantryLocationsByZone[zone].map(loc => <option key={loc} value={loc}>{loc}</option>)}</optgroup>)}</select></label>
    <label>How much is left?<select value={fullness} onChange={e => setFullness(e.target.value)}><option value="">Not specified</option>{fullnessLevels.map(level => <option key={level} value={level}>{fullnessLabels[level]}</option>)}</select></label>
    <label>Expiration date<input type="date" value={expiresAt} onChange={e => setExpiresAt(e.target.value)} /></label>
    <label>Note<textarea rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Opened, for taco night, etc." /></label>
    <button className="button gold full" onClick={save}>Save details</button>
    <button className="button danger full" onClick={remove}><Trash2 size={17} /> Remove from pantry</button>
  </div></div>
}

function Shopping({ items, planCount, setChecks, manualItems, setManualItems, setStoreOverrides, notify, onPurchase }: { items: GroceryItem[]; planCount: number; setChecks: (value: Record<string, boolean> | ((r: Record<string, boolean>) => Record<string, boolean>)) => void; manualItems: GroceryItem[]; setManualItems: (value: GroceryItem[] | ((r: GroceryItem[]) => GroceryItem[])) => void; setStoreOverrides: (value: Record<string, string> | ((r: Record<string, string>) => Record<string, string>)) => void; notify: (s: string) => void; onPurchase: (item: GroceryItem, price: number | null) => void }) {
  const stores = ['Walmart', 'Farmers Market', 'Mercado']
  const [manual, setManual] = useState('')
  const [prices, setPrices] = useState<Record<string, string>>({})
  const grouped = stores.reduce<Record<string, GroceryItem[]>>((acc, store) => ({ ...acc, [store]: items.filter(i => (i.store || 'Walmart') === store) }), {})
  const completed = items.filter(i => i.checked).length
  const setChecked = (item: GroceryItem) => {
    const next = !item.checked
    if (item.source === 'plan') setChecks(c => ({ ...c, [item.id]: next }))
    else setManualItems(all => all.map(x => x.id === item.id ? { ...x, checked: next } : x))
    if (next) {
      const typed = parseFloat(prices[item.id])
      onPurchase(item, Number.isFinite(typed) && typed > 0 ? typed : null)
    }
  }
  const changeStore = (item: GroceryItem, store: string) => item.source === 'plan' ? setStoreOverrides(s => ({ ...s, [item.name]: store })) : setManualItems(all => all.map(x => x.id === item.id ? { ...x, store } : x))
  const addManual = () => { if (!manual.trim()) return; setManualItems(all => [...all, { id: crypto.randomUUID(), name: manual.trim(), amount: 1, unit: 'each', category: 'Other', store: 'Walmart', checked: false, source: 'manual' }]); setManual(''); notify('Item added') }
  return <><div className="shopping-top card"><div className="progress-ring" style={{ '--progress': `${items.length ? completed / items.length * 360 : 0}deg` } as CSSProperties}><span>{completed}<small>of {items.length}</small></span></div><div><p className="eyebrow">Generated from this week</p><h2>{items.length - completed} things left to gather</h2><p>{planCount} recipe needs, pantry quantities already subtracted, plus household reminders.</p></div><button className="button" onClick={() => window.print()}><ListChecks size={18} /> Print list</button></div>
    <div className="notice secure"><Users size={18} /><span><b>Shared-list ready.</b> Demo changes stay on this device. With Neon connected, list changes can sync across household devices.</span></div>
    <div className="manual-add"><input value={manual} onChange={e => setManual(e.target.value)} onKeyDown={e => e.key === 'Enter' && addManual()} placeholder="Add grocery, household, or pet item" /><button className="button gold" onClick={addManual}><Plus size={18} /> Add</button></div>
    <div className="store-columns">{stores.map(store => { const categories = grouped[store].reduce<Record<string, GroceryItem[]>>((acc, item) => { (acc[item.category] ||= []).push(item); return acc }, {}); return <section className="store-card" key={store}><header><div><p className="eyebrow">Store</p><h2>{store}</h2></div><span>{grouped[store].filter(i => !i.checked).length} left</span></header>{Object.entries(categories).map(([category, categoryItems]) => <div className="grocery-category" key={category}><h3>{category}</h3>{categoryItems.map(item => <div className={`grocery-row ${item.checked ? 'done' : ''}`} key={item.id}><button className="check-button" onClick={() => setChecked(item)}>{item.checked && <Check size={15} />}</button><div className="grocery-name"><b>{item.name}</b><small>{item.amount} {item.unit} · {item.source === 'plan' ? 'meal plan' : item.source}</small></div><input className="price-input" type="number" min="0" step="0.01" inputMode="decimal" aria-label={`Price paid for ${item.name}`} placeholder="$" value={prices[item.id] || ''} onChange={e => setPrices(p => ({ ...p, [item.id]: e.target.value }))} /><select aria-label={`Store for ${item.name}`} value={item.store || 'Walmart'} onChange={e => changeStore(item, e.target.value)}>{stores.map(s => <option key={s}>{s}</option>)}</select>{item.source !== 'plan' && <button className="plain-icon" onClick={() => setManualItems(all => all.filter(x => x.id !== item.id))}><X size={16} /></button>}</div>)}</div>)}</section> })}</div>
    <div className="walmart-handoff"><div className="walmart-mark">✦</div><div><p className="eyebrow">Walmart handoff</p><h2>Search your remaining Walmart items</h2><p>Opens product search in a new tab. This first release does not claim to fill a cart automatically.</p></div><a className="button gold" target="_blank" rel="noreferrer" href={`https://www.walmart.com/search?q=${encodeURIComponent(grouped.Walmart.filter(i => !i.checked).map(i => i.name).slice(0, 8).join(' '))}`}>Open Walmart search <ExternalLink size={17} /></a></div>
  </>
}

function Household({ members, setMembers, preferences, setPreferences, connection, installPrompt, installed, onInstall, notify }: { members: Member[]; setMembers: (value: Member[] | ((r: Member[]) => Member[])) => void; preferences: Record<string, unknown>; setPreferences: (value: Record<string, unknown> | ((r: Record<string, unknown>) => Record<string, unknown>)) => void; connection: ConnectionState; installPrompt: InstallPromptEvent | null; installed: boolean; onInstall: () => Promise<void>; notify: (s: string) => void }) {
  const [name, setName] = useState('')
  const addMember = () => { if (!name.trim()) return; const clean = name.trim(); setMembers(m => [...m, { id: crypto.randomUUID(), name: clean, initials: clean.slice(0, 2).toUpperCase(), color: '#6f8064', kind: 'human' }]); setName(''); notify(`${clean} joined the household`) }
  return <div className="book-layout"><section className="member-section"><div className="section-title"><div><p className="eyebrow">One shared household</p><h2>Who gathers at the table?</h2></div><span>{members.filter(m => m.kind === 'human').length} people · {members.filter(m => m.kind === 'dog').length} dog</span></div><div className="member-grid">{members.map(member => <article className="member-card" key={member.id}><span className="large-avatar" style={{ background: member.color }}>{member.initials}</span><div><h3>{member.name}</h3><p>{member.kind === 'dog' ? 'Pet reminders only · never counted as a serving' : member.allergies ? `Allergy: ${member.allergies}` : member.dislikes ? `Dislikes: ${member.dislikes}` : 'No food notes yet'}</p></div><button className="plain-icon" aria-label={`Remove ${member.name}`} onClick={() => setMembers(m => m.filter(x => x.id !== member.id))}><X size={17} /></button></article>)}</div><div className="quick-entry"><input value={name} onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && addMember()} placeholder="Add a household member" /><button onClick={addMember}><Plus /></button></div></section>
    <aside className="settings-card card"><p className="eyebrow">Household defaults</p><h2>The house rules</h2><label>Preferred cuisines<select value={String(preferences.cuisine || 'Flexible')} onChange={e => setPreferences(p => ({ ...p, cuisine: e.target.value }))}><option>Flexible</option><option>Mediterranean</option><option>Mexican-inspired</option><option>Comfort food</option></select></label><label>Weeknight cooking limit<select value={String(preferences.cookingLimit || 45)} onChange={e => setPreferences(p => ({ ...p, cookingLimit: Number(e.target.value) }))}><option value="30">30 minutes</option><option value="45">45 minutes</option><option value="60">60 minutes</option></select></label><label>Everyday budget<select value={String(preferences.budget || 'Balanced')} onChange={e => setPreferences(p => ({ ...p, budget: e.target.value }))}><option value="Frugal">Frugal ($)</option><option value="Balanced">Balanced ($$)</option><option value="Flexible">Flexible ($$$)</option></select></label><label>Week begins<select value={String(preferences.weekBegins || 'Monday')} onChange={e => setPreferences(p => ({ ...p, weekBegins: e.target.value }))}><option>Monday</option><option>Sunday</option></select></label><div className="privacy-note"><PackageCheck size={20} /><p><b>{connection === 'online' ? 'Protected Neon storage' : 'Privacy by default'}</b><span>{connection === 'online' ? 'Household data is shared through authenticated server endpoints. Production secrets never enter the browser.' : 'Pantry photos are temporary. Demo data remains in this browser; production secrets stay server-side.'}</span></p></div><button className="button gold full" onClick={() => notify('Household defaults saved')}>Save house rules</button><div className="install-card"><Smartphone size={22} /><div><b>{installed ? 'Installed on this device' : 'Put Hearth on this phone'}</b><span>{installed ? 'It opens like an app from your home screen.' : installPrompt ? 'Install it for a full-screen, app-like experience.' : /iPhone|iPad|iPod/.test(navigator.userAgent) ? 'In Safari, tap Share, then Add to Home Screen.' : 'Use your browser menu and choose Install app or Add to Home screen.'}</span></div>{installPrompt && !installed && <button className="button" onClick={onInstall}><Download size={17} /> Install</button>}</div></aside></div>
}

function LoginDialog({ onAuthenticated, embedded=false }: { onAuthenticated: () => Promise<boolean>; embedded?:boolean }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError('')
    try {
      const response = await householdFetch('/api/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password, ...(embedded?{embedded:true}:{}) }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Unable to unlock')
      if(!await onAuthenticated())throw new Error('Your browser did not keep the embedded session. Open Hearth & Harvest directly.')
    } catch (err) { setError(err instanceof Error ? err.message : 'Unable to unlock') } finally { setBusy(false) }
  }
  return <div className="modal-backdrop login-backdrop"><form className="dialog login-dialog" onSubmit={submit}><div className="login-seal"><KeyRound /></div><p className="eyebrow">Willowmere Household</p><h2>Unlock the shared hearth</h2><p className="muted">{embedded?'Use your household password to unlock this private Tello workspace. Your direct app sign-in is unchanged.':'Use the household password on each phone. The password is never stored in the browser or database.'}</p><label>Household password<input autoFocus type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></label>{error && <p className="form-error" role="alert">{error}</p>}<button className="button gold full" disabled={busy || !password}>{busy ? 'Opening the hearth…' : 'Enter the household'}</button></form></div>
}

function AddMealDialog({ target, recipes, members, selectedRecipe, setSelectedRecipe, selectedDiners, setSelectedDiners, onClose, onAdd }: { target: { day: number; kind: MealKind }; recipes: Recipe[]; members: Member[]; selectedRecipe: string; setSelectedRecipe: (id: string) => void; selectedDiners: string[]; setSelectedDiners: (ids: string[]) => void; onClose: () => void; onAdd: () => void }) {
  const [search, setSearch] = useState('')
  const humans = members.filter(m => m.kind === 'human')
  const filtered = recipes.filter(r => r.title.toLowerCase().includes(search.toLowerCase()))
  return <div className="modal-backdrop"><div className="dialog add-dialog"><button className="close" onClick={onClose}><X /></button><p className="eyebrow">{days[target.day]} · {target.kind}</p><h2>What sounds good?</h2><label className="search-field"><Search size={18} /><input autoFocus value={search} onChange={e => setSearch(e.target.value)} placeholder="Search your recipe shelf" /></label><div className="picker-list">{filtered.map(recipe => <button className={selectedRecipe === recipe.id ? 'selected' : ''} onClick={() => setSelectedRecipe(recipe.id)} key={recipe.id}><i style={{ background: recipe.color }}>{selectedRecipe === recipe.id && <Check size={16} />}</i><span><b>{recipe.title}</b><small>{recipe.minutes} min · base recipe serves {recipe.servings}</small></span></button>)}</div><div className="diner-picker"><h3>Who’s eating?</h3><p>Quantities scale to {selectedDiners.length} {selectedDiners.length === 1 ? 'serving' : 'servings'}.</p><div>{humans.map(member => <button className={selectedDiners.includes(member.id) ? 'active' : ''} key={member.id} onClick={() => setSelectedDiners(selectedDiners.includes(member.id) ? selectedDiners.filter(id => id !== member.id) : [...selectedDiners, member.id])}><span style={{ background: member.color }}>{member.initials}</span>{member.name}</button>)}</div></div><button className="button gold full" disabled={!selectedRecipe || !selectedDiners.length} onClick={onAdd}><CalendarDays size={18} /> Add to {days[target.day]}</button></div></div>
}

function RecipeDetail({ recipe, pantry, onClose, onAdd, onUpdate, onCooked }: { recipe: Recipe; pantry: PantryItem[]; onClose: () => void; onAdd: () => void; onUpdate: (patch: Partial<Recipe>) => void; onCooked: () => void }) {
  const [notes, setNotes] = useState(recipe.notes || '')
  const [cooking, setCooking] = useState(false)
  const [linkingIndex, setLinkingIndex] = useState<number | null>(null)
  const linkIngredient = (index: number, pantryItemId: string | null) => onUpdate({ ingredients: recipe.ingredients.map((ing, i) => i === index ? { ...ing, linkedPantryItemId: pantryItemId || undefined } : ing) })
  if (cooking) return <CookingMode recipe={recipe} pantry={pantry} onUpdate={onUpdate} onClose={() => setCooking(false)} onFinished={() => { onCooked(); setCooking(false) }} />
  return <div className="modal-backdrop"><div className="dialog recipe-dialog"><button className="close" onClick={onClose}><X /></button><div className={`detail-art ${recipe.imageUrl ? 'has-photo' : ''}`} style={{ background: `linear-gradient(135deg, ${recipe.color}, #14231d)` }}>{recipe.imageUrl ? <img src={recipe.imageUrl} alt={recipe.title} /> : <><span>{recipe.title.split(' ').slice(0, 2).map(w => w[0]).join('')}</span><i /></>}</div><div className="detail-heading"><p className="eyebrow">{recipe.sourceType}</p><h2>{recipe.title}</h2><p>{recipe.description}</p><div><span><Clock3 size={15} /> {recipe.minutes} min</span><span><Users size={15} /> {recipe.servings} servings</span><span>{recipe.cost}</span>{Boolean(recipe.cookedCount) && <span><RotateCcw size={14} /> Cooked {recipe.cookedCount}</span>}</div></div><div className="rating-row"><span>Household rating</span><div>{[1, 2, 3, 4, 5].map(star => <button key={star} className={star <= (recipe.rating || 0) ? 'active' : ''} onClick={() => onUpdate({ rating: star })} aria-label={`${star} stars`}><Star size={21} fill={star <= (recipe.rating || 0) ? 'currentColor' : 'none'} /></button>)}</div></div><div className="recipe-columns"><section><h3>Ingredients</h3><p className="ingredient-summary">{recipe.ingredients.filter(i => resolvePantryMatch(i, pantry)).length} of {recipe.ingredients.length} on hand</p><ul className="ingredient-list">{recipe.ingredients.map((i, index) => { const match = resolvePantryMatch(i, pantry); const color = match ? locationColor(match.location) : undefined; return <li key={`${i.name}-${i.unit}`} className={match ? 'have-it' : 'need-it'}>
  <span className="ingredient-status">{match ? <Check size={14} /> : <X size={14} />}</span>
  <span><b>{formatAmount(i.amount)} {i.unit}</b> {i.name}</span>
  {match?.location ? <span className="pantry-badge location-badge" style={color ? { borderColor: color, color } : undefined}>{match.location}</span> : match ? <span className="pantry-badge">On hand</span> : null}
  <button className="plain-icon" aria-label={`Link ${i.name} to a pantry item`} onClick={() => setLinkingIndex(index)}><Link2 size={14} /></button>
</li> })}</ul></section><section><h3>Method</h3><ol>{recipe.instructions.map((s, i) => <li key={i}>{s}</li>)}</ol></section></div><label className="recipe-notes"><NotebookPen size={18} /> Household notes<textarea rows={3} value={notes} onChange={e => setNotes(e.target.value)} onBlur={() => onUpdate({ notes: notes.trim() })} placeholder="Double the sauce, less salt, everyone loved it…" /></label>{recipe.sourceUrl && <a className="source-link" href={recipe.sourceUrl} target="_blank" rel="noreferrer">View original source at {recipe.source} <ExternalLink size={15} /></a>}<div className="detail-actions"><button className="button" onClick={() => setCooking(true)}><ChefHat size={18} /> Start cooking</button><button className="button gold" onClick={onAdd}><CalendarDays size={18} /> Add to calendar</button></div></div>
  {linkingIndex !== null && <IngredientLinkDialog ingredient={recipe.ingredients[linkingIndex]} pantry={pantry} onLink={id => { linkIngredient(linkingIndex, id); setLinkingIndex(null) }} onClose={() => setLinkingIndex(null)} />}</div>
}

function IngredientLinkDialog({ ingredient, pantry, onLink, onClose }: { ingredient: Ingredient; pantry: PantryItem[]; onLink: (pantryItemId: string | null) => void; onClose: () => void }) {
  const [search, setSearch] = useState('')
  const term = search.trim().toLowerCase()
  const confirmed = pantry.filter(item => item.confirmed && (!term || item.name.toLowerCase().includes(term)))
  const autoMatch = findPantryItem(ingredient.name, pantry)
  return <div className="modal-backdrop"><div className="dialog small">
    <button className="close" onClick={onClose}><X /></button>
    <div className="dialog-icon"><Link2 /></div>
    <p className="eyebrow">Link ingredient</p>
    <h2>{ingredient.name}</h2>
    <p className="muted">Pick the exact pantry item this ingredient is. It'll stay linked for this recipe, show up as on hand, and skip the shopping list while it's confirmed in your pantry.</p>
    {ingredient.linkedPantryItemId && <button className="button full" onClick={() => onLink(null)}><X size={16} /> Clear manual link</button>}
    <label className="search-field" style={{ margin: '.9rem 0' }}><Search size={18} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search your confirmed pantry" autoFocus /></label>
    <div className="location-grid ingredient-link-grid">
      {confirmed.map(item => { const color = locationColor(item.location); const isLinked = ingredient.linkedPantryItemId === item.id; const isAuto = !ingredient.linkedPantryItemId && autoMatch?.id === item.id; return (
        <button key={item.id} className={`location-tile ${isLinked || isAuto ? 'linked' : ''}`} style={color ? { '--zone-color': color } as CSSProperties : undefined} onClick={() => onLink(item.id)}>
          <span>{item.name}</span>
          <small>{item.location || (isAuto ? 'Auto-matched' : 'No location set')}</small>
        </button>
      ) })}
      {!confirmed.length && <p className="muted">No confirmed pantry items match “{search}”.</p>}
    </div>
  </div></div>
}

function CookingMode({ recipe, pantry, onUpdate, onClose, onFinished }: { recipe: Recipe; pantry: PantryItem[]; onUpdate: (patch: Partial<Recipe>) => void; onClose: () => void; onFinished: () => void }) {
  const [step, setStep] = useState(0)
  const [checked, setChecked] = useState<Record<number, boolean>>({})
  const [linkingIndex, setLinkingIndex] = useState<number | null>(null)
  const linkIngredient = (index: number, pantryItemId: string | null) => onUpdate({ ingredients: recipe.ingredients.map((ing, i) => i === index ? { ...ing, linkedPantryItemId: pantryItemId || undefined } : ing) })
  useEffect(() => {
    let lock: { release: () => Promise<void> } | undefined
    const wakeLock = (navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock
    wakeLock?.request('screen').then(value => { lock = value }).catch(() => undefined)
    return () => { void lock?.release() }
  }, [])
  const steps = recipe.instructions.length ? recipe.instructions : ['Follow your household notes and cook until safely done.']
  return <div className="modal-backdrop cooking-backdrop"><div className="cooking-mode"><header><div><p className="eyebrow">Cooking mode</p><h2>{recipe.title}</h2></div><button onClick={onClose} aria-label="Close cooking mode"><X /></button></header><div className="cooking-layout"><aside><h3>Ingredients</h3>{recipe.ingredients.map((ingredient, index) => { const match = resolvePantryMatch(ingredient, pantry); const color = match ? locationColor(match.location) : undefined; return <div className={`ingredient-row ${checked[index] ? 'checked' : ''}`.trim()} key={`${ingredient.name}-${index}`}>
    <button className="check-box" onClick={() => setChecked(current => ({ ...current, [index]: !current[index] }))}>{checked[index] && <Check size={16} />}</button>
    <b>{formatAmount(ingredient.amount)} {ingredient.unit}</b>
    <span className="cooking-ingredient-name">{ingredient.name}{match && <span className="pantry-badge location-badge" style={color ? { borderColor: color, color } : undefined}>{match.location || 'On hand'}</span>}</span>
    <button className="plain-icon" aria-label={`Link ${ingredient.name} to a pantry item`} onClick={() => setLinkingIndex(index)}><Link2 size={14} /></button>
  </div> })}</aside><main><span className="step-count">Step {step + 1} of {steps.length}</span><p>{steps[step]}</p><div><button className="button" disabled={step === 0} onClick={() => setStep(value => value - 1)}><ChevronLeft /> Back</button>{step < steps.length - 1 ? <button className="button gold" onClick={() => setStep(value => value + 1)}>Next <ChevronRight /></button> : <button className="button gold" onClick={onFinished}><Check /> Finished cooking</button>}</div></main></div></div>
  {linkingIndex !== null && <IngredientLinkDialog ingredient={recipe.ingredients[linkingIndex]} pantry={pantry} onLink={id => { linkIngredient(linkingIndex, id); setLinkingIndex(null) }} onClose={() => setLinkingIndex(null)} />}</div>
}

function ManualRecipeDialog({ onClose, onSave }: { onClose: () => void; onSave: (r: Recipe) => void }) {
  const [title, setTitle] = useState('')
  const [ingredients, setIngredients] = useState('')
  const [instructions, setInstructions] = useState('')
  const save = () => {
    if (!title.trim() || !ingredients.trim()) return
    onSave({ id: crypto.randomUUID(), title: title.trim(), description: 'A recipe from our household.', cuisine: 'Family', minutes: 40, cost: '$$', servings: 4, color: '#765248', sourceType: 'Family recipe', ingredients: ingredients.split('\n').filter(Boolean).map(parseIngredientLine), instructions: instructions.split('\n').filter(Boolean).map(line => line.trim()) })
  }
  return <div className="modal-backdrop"><div className="dialog"><button className="close" onClick={onClose}><X /></button><p className="eyebrow">Household cookbook</p><h2>Add a family recipe</h2><label>Recipe name<input value={title} onChange={e => setTitle(e.target.value)} placeholder="Grandma’s tomato soup" /></label><label>Ingredients <small>One per line</small><textarea rows={5} value={ingredients} onChange={e => setIngredients(e.target.value)} placeholder={'2 cans tomatoes\n1 onion\n3 cups broth'} /></label><label>Instructions <small>One step per line</small><textarea rows={5} value={instructions} onChange={e => setInstructions(e.target.value)} /></label><button className="button gold full" onClick={save}>Save to recipe shelf</button></div></div>
}

export default App
