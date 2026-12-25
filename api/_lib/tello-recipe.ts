import { searchMealDb, lookupMealDb } from './mealdb.js'
import { matchRecipesToPantry, type Recipe, type PantryItem, type Member } from '../../src/model.js'
import { readState, writeState, readExistingRecipeLibrary, readExistingRecipeMatchState } from './db.js'
export const recipeSummary=(r:Recipe)=>({id:r.id,title:r.title,cuisine:r.cuisine,source:r.sourceType,sourceName:r.source??null,sourceUrl:r.sourceUrl??null,ingredients:r.ingredients.map(x=>x.name).slice(0,20)})
export const searchRecipeResults=async(q:string)=>{if(q.length<2||q.length>80)throw Error('Use a meal name with 2–80 characters.');return (await searchMealDb(q)).map(recipeSummary)}
export async function recipeRead(op:string,q:string){
 if(op==='recipe_search')return {source:'TheMealDB',recipes:await searchRecipeResults(q),notice:'Review actual ingredients and labels before use.'};
 if(op==='recipe_library'){
  const recipes=await readExistingRecipeLibrary() as Recipe[];
  return {source:'Recipe library',recipes:recipes.filter(x=>!q||x.title.toLowerCase().includes(q.toLowerCase())).slice(0,30).map(recipeSummary),total:recipes.length};
 }
 if(op==='recipe_matches'){
  const state=await readExistingRecipeMatchState();
  const matches=matchRecipesToPantry(state.recipes as Recipe[],state.pantry as PantryItem[],state.members as Member[]).filter(x=>!x.conflict).slice(0,5)
  return {source:'Saved recipe library matched to confirmed pantry',recipes:matches.map(x=>({...recipeSummary(x.recipe),matched:x.matched,total:x.total,missing:x.missing.map(i=>i.name)})),notice:'Ingredient matching is approximate; verify quantities and labels.'}
 }
 throw Error('Unknown recipe read')
}
export async function recipeSave(body:unknown){
 if(!body||typeof body!=='object'||Array.isArray(body))throw Error('Invalid recipe action')
 const p=body as {op?:string;id?:string;title?:string}
 if(Object.keys(p).some(k=>!['op','id','title'].includes(k))||p.op!=='save_recipe'||typeof p.id!=='string'||!/^mealdb-\d{4,12}$/.test(p.id)||typeof p.title!=='string'||!p.title||p.title.length>240)throw Error('Use an exact sourced recipe ID and title.')
 const current=await readState()
 const duplicate=(current.state.recipes as Recipe[]).find(x=>x.id===p.id)
 if(duplicate){if(duplicate.title!==p.title)throw Error('Recipe title changed; review again.');return {ok:true,verified:true,alreadySaved:true,householdRevision:current.revision,recipe:recipeSummary(duplicate)}}
 const recipe=await lookupMealDb(p.id.slice(7))
 if(!recipe||recipe.title!==p.title)throw Error('Recipe source changed or is unavailable. Search again.')
 const saved=await writeState({...current.state,recipes:[...current.state.recipes,recipe]},current.revision)
 if(!saved)throw Error('The recipe library changed. Search again before saving.')
 return {ok:true,verified:true,alreadySaved:false,householdRevision:saved.revision,recipe:recipeSummary(recipe)}
}
