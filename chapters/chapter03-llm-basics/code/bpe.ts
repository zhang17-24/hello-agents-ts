/**
 * 第 3 章：BPE（Byte Pair Encoding）分词（对应原书 BPE.py 的 TS 移植）
 *
 * BPE 是现代 LLM 分词的核心算法：从字符级出发，
 * 反复合并语料中最频繁出现的相邻符号对，逐步得到子词词表。
 * 它优雅地平衡了「词表大小」与「未知词问题」。
 *
 * 运行：npx tsx chapters/chapter03-llm-basics/code/bpe.ts
 */

/** 词表：词（空格分隔的符号串）→ 频次 */
type Vocab = Map<string, number>;

/** 统计所有相邻符号对的频次 */
function getStats(vocab: Vocab): Map<string, number> {
  const pairs = new Map<string, number>();
  for (const [word, freq] of vocab) {
    const symbols = word.split(" ");
    for (let i = 0; i < symbols.length - 1; i++) {
      const key = `${symbols[i]},${symbols[i + 1]}`;
      pairs.set(key, (pairs.get(key) ?? 0) + freq);
    }
  }
  return pairs;
}

/** 合并词表中所有出现的指定符号对 */
function mergeVocab(pair: [string, string], vocab: Vocab): Vocab {
  const merged = pair.join("");
  const out: Vocab = new Map();
  for (const [word, freq] of vocab) {
    // 把独立的 "a b" 合并为 "ab"（按整个符号切分，不跨符号边界）
    const symbols = word.split(" ");
    const newSymbols: string[] = [];
    let i = 0;
    while (i < symbols.length) {
      if (i + 1 < symbols.length && symbols[i] === pair[0] && symbols[i + 1] === pair[1]) {
        newSymbols.push(merged);
        i += 2;
      } else {
        newSymbols.push(symbols[i]!);
        i += 1;
      }
    }
    out.set(newSymbols.join(" "), freq);
  }
  return out;
}

// 语料库：每个词末尾加 </w> 表示结束，并切分为字符
let vocab: Vocab = new Map([
  ["h u g </w>", 1],
  ["p u g </w>", 1],
  ["p u n </w>", 1],
  ["b u n </w>", 1],
]);

const numMerges = 4;

for (let i = 0; i < numMerges; i++) {
  const pairs = getStats(vocab);
  if (pairs.size === 0) break;
  let bestKey = "";
  let bestFreq = -1;
  for (const [key, freq] of pairs) {
    if (freq > bestFreq) {
      bestFreq = freq;
      bestKey = key;
    }
  }
  const best: [string, string] = bestKey.split(",") as [string, string];
  vocab = mergeVocab(best, vocab);
  console.log(`第${i + 1}次合并: ${best[0]} + ${best[1]} -> ${best.join("")}`);
  console.log(`新词表: ${[...vocab.keys()].join("  |  ")}`);
  console.log("-".repeat(50));
}
