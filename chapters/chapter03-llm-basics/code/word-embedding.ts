/**
 * 第 3 章：词向量（对应原书 Word_Embedding.py 的 TS 移植）
 *
 * 词向量把词语映射到稠密向量空间，使语义关系变成几何关系。
 * 经典例子：king - man + woman ≈ queen。
 * 原书用 numpy，本文件用纯 TS 数组实现同样的向量运算。
 *
 * 运行：npx tsx chapters/chapter03-llm-basics/code/word-embedding.ts
 */

type Vector = number[];

/** 向量点积 */
function dot(a: Vector, b: Vector): number {
  return a.reduce((sum, v, i) => sum + v * (b[i] ?? 0), 0);
}

/** 向量 L2 范数 */
function norm(a: Vector): number {
  return Math.sqrt(dot(a, a));
}

/** 向量加减 */
function vecOp(a: Vector, b: Vector, op: (x: number, y: number) => number): Vector {
  return a.map((v, i) => op(v, b[i] ?? 0));
}

/** 余弦相似度 */
function cosineSimilarity(a: Vector, b: Vector): number {
  return dot(a, b) / (norm(a) * norm(b));
}

// 学习到的简化二维词向量
const embeddings: Record<string, Vector> = {
  king: [0.9, 0.8],
  queen: [0.9, 0.2],
  man: [0.7, 0.9],
  woman: [0.7, 0.3],
};

// king - man + woman
const resultVec = vecOp(vecOp(embeddings.king!, embeddings.man!, (x, y) => x - y), embeddings.woman!, (x, y) => x + y);

// 计算结果向量与 queen 的相似度
const sim = cosineSimilarity(resultVec, embeddings.queen!);

console.log(`king - man + woman 的结果向量: [${resultVec.map((v) => v.toFixed(1)).join(", ")}]`);
console.log(`该结果与 "queen" 的相似度: ${sim.toFixed(4)}`);
console.log(`该结果与 "king" 的相似度: ${cosineSimilarity(resultVec, embeddings.king!).toFixed(4)}`);
console.log("结论：king - man + woman 更接近 queen——语义关系在向量空间中表现为几何运算！");
