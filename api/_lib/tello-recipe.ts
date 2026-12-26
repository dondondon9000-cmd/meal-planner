import { searchMealDb, lookupMealDb } from './mealdb.js'
import { matchRecipesToPantry, type Recipe, type PantryItem, type Member } from '../../src/model.js'
import { readExistingRecipeRevision, writeExistingRecipes, readExistingRecipeLibrary, readExistingRecipeMatchState } from './db.js'
import {digest,validRevision} from './tello-legacy-proof.js'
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
// Read-only exact sourced recipe, bind content and existing household revision.
export async function recipePreview(id:string){
 if(!/^mealdb-\d{4,12}$/.test(id))throw Error('Use exact recipe ID')
 const current=await readExistingRecipeRevision()
 if((current.recipes as Recipe[]).some(r=>r.id===id))throw Error('Already saved')
 const recipe=await lookupMealDb(id.slice(7))
 if(!recipe||recipe.id!==id||Buffer.byteLength(JSON.stringify(recipe))>20000)throw Error('Exact source unavailable')
 return {householdRevision:current.revision,recipeDigest:digest(recipe),before:null,after:recipe}
}
export async function recipeSave(body:unknown,proofExpiry:number){
 if(!body||typeof body!=='object'||Array.isArray(body))throw Error('Invalid recipe action')
 const p=body as {op?:string;id?:string;title?:string;householdRevision?:number;recipeDigest?:string}
 if(Object.keys(p).some(k=>!['op','id','title','householdRevision','recipeDigest'].includes(k))||p.op!=='save_recipe'||typeof p.id!=='string'||!/^mealdb-\d{4,12}$/.test(p.id)||typeof p.title!=='string'||!p.title||p.title.length>240||!validRevision(p.householdRevision)||typeof p.recipeDigest!=='string'||! /^[a-f0-9]{64}$/.test(p.recipeDigest))throw Error('Exact reviewed recipe required')
 const current=await readExistingRecipeRevision()
 if(current.revision!==p.householdRevision||(current.recipes as Recipe[]).some(x=>x.id===p.id))throw Error('Recipe library changed; review again.')
 const recipe=await lookupMealDb(p.id.slice(7))
 if(!recipe||recipe.id!==p.id||recipe.title!==p.title||digest(recipe)!==p.recipeDigest)throw Error('Recipe contents changed; review again.')
 if(!Number.isSafeInteger(proofExpiry)||Date.now()>=proofExpiry)throw Error('Owner confirmation expired before recipe write.')
 const saved=await writeExistingRecipes([...current.recipes,recipe],current.revision,proofExpiry)
 if(!saved||saved.revision!==current.revision+1||!Array.isArray(saved.recipes)||digest(saved.recipes)!==digest([...current.recipes,recipe]))throw Error('Recipe write not verified; check library before retry.')
 return {ok:true,verified:true,alreadySaved:false,householdRevision:saved.revision,recipe:recipeSummary(recipe)}
}
