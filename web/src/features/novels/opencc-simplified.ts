import { ConverterFactory } from "opencc-js/core"
import characterTable from "opencc-js/dict/TSCharacters"
import phrases from "opencc-js/dict/TSPhrases"

export function create() {
  return ConverterFactory([phrases, characterTable])
}
