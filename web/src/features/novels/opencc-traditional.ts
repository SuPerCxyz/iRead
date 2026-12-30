import { Trie } from "opencc-js/core"
import characterTable from "opencc-js/dict/STCharacters"
import phraseUrl from "opencc-js/dict/STPhrases?url"

// 大词表作为独立同源静态文件，只有选择繁体时才下载。
export async function create() {
  const { default: phrases } = await import(/* @vite-ignore */ phraseUrl) as { default: string }
  const trie = new Trie()
  trie.loadDictGroup([phrases, characterTable])
  return trie
}
