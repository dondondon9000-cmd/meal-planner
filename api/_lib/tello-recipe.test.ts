import {beforeEach,test,expect,vi} from 'vitest'
vi.mock('./db.js',()=>({readState:vi.fn(),writeState:vi.fn()}))
vi.mock('./mealdb.js',()=>({searchMealDb:vi.fn(),lookupMealDb:vi.fn()}))
import {readState,writeState} from './db'
import {searchMealDb,lookupMealDb} from './mealdb'
import {recipeRead,recipeSave} from './tello-recipe'
const recipe={id:'mealdb-12345',title:'Tomato pasta',description:'Pasta',cuisine:'Italian',minutes:45,cost:'$$' as const,servings:4,ingredients:[{name:'tomato',amount:1,unit:'each',category:'Produce'}],instructions:['Cook'],sourceType:'Sourced recipe' as const,source:'TheMealDB',color:'#fff'}
const state={recipes:[],members:[],slots:[],pantry:[],manualItems:[],groceryChecks:{},storeOverrides:{},preferences:{}}
beforeEach(()=>{vi.resetAllMocks();vi.mocked(readState).mockResolvedValue({state,revision:2,updatedAt:null});vi.mocked(searchMealDb).mockResolvedValue([recipe]);vi.mocked(lookupMealDb).mockResolvedValue(recipe);vi.mocked(writeState).mockResolvedValue({revision:3,updatedAt:null})})
test('search returns only public recipe summaries',async()=>{const r=await recipeRead('recipe_search','pasta');expect(r.recipes[0].title).toBe('Tomato pasta');expect(r.recipes[0]).not.toHaveProperty('instructions');expect(writeState).not.toHaveBeenCalled()})
test('save re-fetches exact source ID and uses revision to append only that recipe',async()=>{const r=await recipeSave({op:'save_recipe',id:recipe.id,title:recipe.title});expect(r.verified).toBe(true);expect(lookupMealDb).toHaveBeenCalledWith('12345');expect(writeState).toHaveBeenCalledWith({...state,recipes:[recipe]},2)})
test('source title mismatch, invalid recipe id and stale revision do not save',async()=>{await expect(recipeSave({op:'save_recipe',id:recipe.id,title:'fake'})).rejects.toThrow();await expect(recipeSave({op:'save_recipe',id:'invented',title:'fake'})).rejects.toThrow();expect(writeState).not.toHaveBeenCalled();vi.mocked(writeState).mockResolvedValue(null);await expect(recipeSave({op:'save_recipe',id:recipe.id,title:recipe.title})).rejects.toThrow('changed')})
test('existing recipe idempotent and no write',async()=>{vi.mocked(readState).mockResolvedValue({state:{...state,recipes:[recipe]},revision:3,updatedAt:null});expect((await recipeSave({op:'save_recipe',id:recipe.id,title:recipe.title})).alreadySaved).toBe(true);expect(writeState).not.toHaveBeenCalled()})
