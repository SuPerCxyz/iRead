import { Trie } from "opencc-js/core"
import characterTable from "opencc-js/dict/TSCharacters"
import phrases from "opencc-js/dict/TSPhrases"

export function create() {
  const trie = new Trie()
  trie.loadDictGroup([phrases, characterTable])
  return trie
}
