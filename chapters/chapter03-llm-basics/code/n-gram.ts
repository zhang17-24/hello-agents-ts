/**
 * 第 3 章：N-gram 语言模型（对应原书 N_gram.py 的 TS 移植）
 *
 * 语言模型的核心任务：给一句话打分（概率）。
 * 用链式法则把句子概率分解为条件概率的连乘，
 * N-gram 假设「当前词只与前 N-1 个词有关」来近似条件概率。
 *
 * 运行：npx tsx chapters/chapter03-llm-basics/code/n-gram.ts
 */

/** 示例语料库（与教程讲解保持一致） */
const corpus = "datawhale agent learns datawhale agent works";
const tokens = corpus.split(" ");
const totalTokens = tokens.length;

/** 统计 bigram（二元组）频次 */
function countBigrams(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (let i = 0; i < tokens.length - 1; i++) {
    const key = `${tokens[i]} ${tokens[i + 1]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

const bigramCounts = countBigrams(tokens);
const countOf = (word: string) => tokens.filter((t) => t === word).length;

// --- 第一步：计算 P(datawhale) ---
const countDatawhale = countOf("datawhale");
const pDatawhale = countDatawhale / totalTokens;
console.log(`第一步: P(datawhale) = ${countDatawhale}/${totalTokens} = ${pDatawhale.toFixed(3)}`);

// --- 第二步：计算 P(agent|datawhale) ---
const countDatawhaleAgent = bigramCounts.get("datawhale agent") ?? 0;
const pAgentGivenDatawhale = countDatawhaleAgent / countDatawhale;
console.log(`第二步: P(agent|datawhale) = ${countDatawhaleAgent}/${countDatawhale} = ${pAgentGivenDatawhale.toFixed(3)}`);

// --- 第三步：计算 P(learns|agent) ---
const countAgentLearns = bigramCounts.get("agent learns") ?? 0;
const countAgent = countOf("agent");
const pLearnsGivenAgent = countAgentLearns / countAgent;
console.log(`第三步: P(learns|agent) = ${countAgentLearns}/${countAgent} = ${pLearnsGivenAgent.toFixed(3)}`);

// --- 最后：将概率连乘 ---
const pSentence = pDatawhale * pAgentGivenDatawhale * pLearnsGivenAgent;
console.log(
  `最后: P("datawhale agent learns") ≈ ${pDatawhale.toFixed(3)} * ${pAgentGivenDatawhale.toFixed(3)} * ${pLearnsGivenAgent.toFixed(3)} = ${pSentence.toFixed(3)}`,
);
