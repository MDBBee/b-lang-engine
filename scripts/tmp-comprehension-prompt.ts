/**
 * Prints the comprehension prompts the model is actually sent.
 *
 * No model call and no database: the builders are pure, so this is how to read what a
 * change to the comprehension rules did before paying for a generation.
 */
import { getPromptBuilder, buildMixedPrompt } from "../src/core/llm/prompts.js"
import { SUBTESTS } from "../src/modules/tests/validation.js"

console.log("######## SINGLE-SKILL COMPREHENSION, 7 ########")
console.log(getPromptBuilder("comprehension")("<<<lecture content>>>", "normal", 7))
console.log("\n\n######## MIXED, 21 ACROSS ALL 7 ########")
console.log(buildMixedPrompt("<<<lecture content>>>", "hard", 21, SUBTESTS))
