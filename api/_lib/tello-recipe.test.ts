import {beforeEach,test,expect,vi} from 'vitest'
vi.mock('./db.js',()=>({readState:vi.fn(),writeState:vi.fn(),readExistingRecipeRevision:vi.fn(),writeExistingRecipes:vi.fn(),readExistingRecipeLibrary:vi.fn(),readExistingRecipeMatchState:vi.fn()}))
vi.mock('./mealdb.js',()=>({searchMealDb:vi.fn(),lookupMealDb:vi.fn()}))
import {readState,writeState,readExistingRecipeRevision,writeExistingRecipes,readExistingRecipeLibrary,readExistingRecipeMatchState} from './db'
import {searchMealDb,lookupMealDb} from './mealdb'
import {digest} from './tello-legacy-proof.js'
import {recipeRead,recipeSave,recipePreview} from './tello-recipe'
const recipe={id:'mealdb-12345',title:'Tomato pasta',description:'Pasta',cuisine:'Italian',minutes:45,cost:'$$' as const,servings:4,ingredients:[{name:'tomato',amount:1,unit:'each',category:'Produce'}],instructions:['Cook'],sourceType:'Sourced recipe' as const,source:'TheMealDB',color:'#fff'}
const state={recipes:[],members:[],slots:[],pantry:[],manualItems:[],groceryChecks:{},storeOverrides:{},preferences:{}}
beforeEach(()=>{vi.resetAllMocks();vi.mocked(readState).mockResolvedValue({state,revision:2,updatedAt:null});vi.mocked(searchMealDb).mockResolvedValue([recipe]);vi.mocked(lookupMealDb).mockResolvedValue(recipe);vi.mocked(writeState).mockResolvedValue({revision:3,updatedAt:null});vi.mocked(readExistingRecipeRevision).mockResolvedValue({recipes:[],revision:2});vi.mocked(writeExistingRecipes).mockResolvedValue({recipes:[recipe],revision:3})})
test('search returns only public recipe summaries',async()=>{const r=await recipeRead('recipe_search','pasta');expect(r.recipes[0].title).toBe('Tomato pasta');expect(r.recipes[0]).not.toHaveProperty('instructions');expect(writeState).not.toHaveBeenCalled()})
const body={op:'save_recipe',id:recipe.id,title:recipe.title,householdRevision:2,recipeDigest:digest(recipe)}
test('preview exact recipe digest and revision, then save appends only that recipe',async()=>{
 const p=await recipePreview(recipe.id);expect(p).toMatchObject({before:null,after:recipe,recipeDigest:digest(recipe),householdRevision:2});expect(writeExistingRecipes).not.toHaveBeenCalled()
 const r=await recipeSave(body,Date.now()+45000);expect(r.verified).toBe(true);expect(writeExistingRecipes).toHaveBeenCalledWith([recipe],2,expect.any(Number))
})
test('source changed, missing proof revisions, invalid ID, stale revision and nonexistent CAS never verify',async()=>{
 for(const b of [{...body,title:'fake'},{...body,id:'invented'},{...body,householdRevision:1},{...body,recipeDigest:'a'.repeat(64)},{...body,recipeDigest:undefined}])await expect(recipeSave(b,Date.now()+45000)).rejects.toThrow()
 expect(writeExistingRecipes).not.toHaveBeenCalled();vi.mocked(writeExistingRecipes).mockResolvedValue(null);await expect(recipeSave(body,Date.now()+45000)).rejects.toThrow('not verified')
})
test('existing recipe/replay rejected without any write',async()=>{vi.mocked(readExistingRecipeRevision).mockResolvedValue({recipes:[recipe],revision:3});await expect(recipeSave(body,Date.now()+45000)).rejects.toThrow('changed');expect(writeExistingRecipes).not.toHaveBeenCalled();await expect(recipePreview(recipe.id)).rejects.toThrow('Already saved')})

test('library and match reads use existing-only projected sources, never state initializer or writer',async()=>{
 vi.mocked(readExistingRecipeLibrary).mockResolvedValue([recipe]);
 vi.mocked(readExistingRecipeMatchState).mockResolvedValue({recipes:[recipe],pantry:[],members:[]});
 expect(await recipeRead('recipe_library','')).toMatchObject({source:'Recipe library',recipes:[expect.objectContaining({title:'Tomato pasta'})],total:1})
 expect(await recipeRead('recipe_matches','')).toMatchObject({source:'Saved recipe library matched to confirmed pantry',recipes:[expect.objectContaining({title:'Tomato pasta',matched:0,total:1,missing:['tomato']})]})
 expect(readExistingRecipeLibrary).toHaveBeenCalledTimes(1);expect(readExistingRecipeMatchState).toHaveBeenCalledTimes(1);
 expect(readState).not.toHaveBeenCalled();expect(writeState).not.toHaveBeenCalled();
})
test('unavailable existing recipe sources never become false empty results',async()=>{
 vi.mocked(readExistingRecipeLibrary).mockRejectedValue(new Error('Missing household'))
 vi.mocked(readExistingRecipeMatchState).mockRejectedValue(new Error('Malformed household'))
 await expect(recipeRead('recipe_library','')).rejects.toThrow('Missing household')
 await expect(recipeRead('recipe_matches','')).rejects.toThrow('Malformed household')
 expect(readState).not.toHaveBeenCalled();expect(writeState).not.toHaveBeenCalled();
})
