/**
 * 第 3 章：教育版 Transformer（对应原书 Transformer.py 的 TS 移植）
 *
 * "Attention Is All You Need" 的编码器-解码器架构，
 * 用纯 TypeScript 数组实现（原书用 PyTorch）。
 * 本实现不追求性能，追求可读性——每个模块都能对着论文公式看。
 *
 * 矩阵表示：number[][]（[行][列]），batch 维度省略（batch=1 的教学简化）。
 *
 * 运行：npx tsx chapters/chapter03-llm-basics/code/transformer.ts
 */

type Matrix = number[][];

// ─── 矩阵运算基础（对应 numpy/torch 的核心操作）──────────────────────

function zeros(rows: number, cols: number): Matrix {
  return Array.from({ length: rows }, () => Array<number>(cols).fill(0));
}

function randn(rows: number, cols: number): Matrix {
  // 标准正态分布近似（Box-Muller）
  return Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => {
      const u = Math.random() || 1e-9;
      const v = Math.random();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }),
  );
}

function matmul(a: Matrix, b: Matrix): Matrix {
  if ((a[0]?.length ?? 0) !== b.length) {
    throw new Error(`矩阵维度不匹配：${a.length}x${a[0]?.length} 与 ${b.length}x${b[0]?.length}`);
  }
  const out = zeros(a.length, b[0]?.length ?? 0);
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < (b[0]?.length ?? 0); j++) {
      let sum = 0;
      for (let k = 0; k < b.length; k++) {
        sum += a[i]![k]! * b[k]![j]!;
      }
      out[i]![j] = sum;
    }
  }
  return out;
}

/** 转置 */
function transpose(m: Matrix): Matrix {
  const out = zeros(m[0]?.length ?? 0, m.length);
  for (let i = 0; i < m.length; i++) {
    for (let j = 0; j < (m[0]?.length ?? 0); j++) {
      out[j]![i] = m[i]![j]!;
    }
  }
  return out;
}

function add(a: Matrix, b: Matrix): Matrix {
  return a.map((row, i) => row.map((v, j) => v + b[i]![j]!));
}

function scale(m: Matrix, s: number): Matrix {
  return m.map((row) => row.map((v) => v * s));
}

/** 按最后一个维度做 softmax */
function softmax(m: Matrix): Matrix {
  return m.map((row) => {
    const maxVal = Math.max(...row);
    const exps = row.map((v) => Math.exp(v - maxVal)); // 减最大值防溢出
    const sum = exps.reduce((s, v) => s + v, 0);
    return exps.map((v) => v / sum);
  });
}

function relu(m: Matrix): Matrix {
  return m.map((row) => row.map((v) => Math.max(0, v)));
}

/** 按行切片（对应 Python 的 x[:, start:end]） */
function sliceRows(m: Matrix, start: number, end: number): Matrix {
  return m.slice(start, end);
}

function assertShape(m: Matrix, name: string, rows: number, cols: number): void {
  if (m.length !== rows || (m[0]?.length ?? 0) !== cols) {
    throw new Error(`${name} 形状错误：期望 ${rows}x${cols}，实际 ${m.length}x${m[0]?.length}`);
  }
}

// ─── 1. 多头注意力（论文 §3.2.2）─────────────────────────────────────

class MultiHeadAttention {
  private readonly dModel: number;
  private readonly numHeads: number;
  private readonly dK: number;
  private readonly wQ: Matrix;
  private readonly wK: Matrix;
  private readonly wV: Matrix;
  private readonly wO: Matrix;

  constructor(dModel: number, numHeads: number) {
    if (dModel % numHeads !== 0) throw new Error("d_model 必须能被 num_heads 整除");
    this.dModel = dModel;
    this.numHeads = numHeads;
    this.dK = dModel / numHeads;
    this.wQ = randn(dModel, dModel);
    this.wK = randn(dModel, dModel);
    this.wV = randn(dModel, dModel);
    this.wO = randn(dModel, dModel);
  }

  /** 缩放点积注意力（论文公式 1）：softmax(QK^T/√d_k) V */
  private scaledDotProductAttention(q: Matrix, k: Matrix, v: Matrix, mask?: Matrix): Matrix {
    // 1. 计算注意力得分 QK^T / √d_k
    const scores = scale(matmul(q, transpose(k)), 1 / Math.sqrt(this.dK));
    // 2. 应用掩码（mask 为 0 的位置置为 -1e9，softmax 后趋近 0）
    if (mask) {
      for (let i = 0; i < scores.length; i++) {
        for (let j = 0; j < (scores[0]?.length ?? 0); j++) {
          if (mask[i]![j] === 0) scores[i]![j] = -1e9;
        }
      }
    }
    // 3. softmax 得到注意力权重
    const probs = softmax(scores);
    // 4. 加权求和
    return matmul(probs, v);
  }

  /** (seq_len, d_model) → (num_heads, seq_len, d_k) */
  private splitHeads(x: Matrix): Matrix[] {
    const heads: Matrix[] = [];
    for (let h = 0; h < this.numHeads; h++) {
      const head = zeros(x.length, this.dK);
      for (let i = 0; i < x.length; i++) {
        for (let j = 0; j < this.dK; j++) {
          head[i]![j] = x[i]![h * this.dK + j]!;
        }
      }
      heads.push(head);
    }
    return heads;
  }

  /** (num_heads, seq_len, d_k) → (seq_len, d_model) */
  private combineHeads(heads: Matrix[]): Matrix {
    const seqLen = heads[0]?.length ?? 0;
    const out = zeros(seqLen, this.dModel);
    for (let h = 0; h < this.numHeads; h++) {
      for (let i = 0; i < seqLen; i++) {
        for (let j = 0; j < this.dK; j++) {
          out[i]![h * this.dK + j] = heads[h]![i]![j]!;
        }
      }
    }
    return out;
  }

  forward(q: Matrix, k: Matrix, v: Matrix, mask?: Matrix): Matrix {
    const qHeads = this.splitHeads(matmul(q, this.wQ));
    const kHeads = this.splitHeads(matmul(k, this.wK));
    const vHeads = this.splitHeads(matmul(v, this.wV));
    const attended = qHeads.map((qh, h) =>
      this.scaledDotProductAttention(qh, kHeads[h]!, vHeads[h]!, mask),
    );
    return matmul(this.combineHeads(attended), this.wO);
  }
}

// ─── 2. 位置前馈网络（论文 §3.3）────────────────────────────────────

class PositionWiseFeedForward {
  private readonly linear1: Matrix;
  private readonly linear2: Matrix;

  constructor(dModel: number, dFf: number, _dropout = 0.1) {
    this.linear1 = randn(dModel, dFf);
    this.linear2 = randn(dFf, dModel);
  }

  forward(x: Matrix): Matrix {
    // FFN(x) = max(0, xW1)W2  （教学版略去 dropout）
    const hidden = relu(matmul(x, this.linear1));
    return matmul(hidden, this.linear2);
  }
}

// ─── 3. 位置编码（论文 §3.5）：正弦位置编码 ─────────────────────────

class PositionalEncoding {
  private readonly pe: Matrix;

  constructor(dModel: number, maxLen = 5000) {
    this.pe = zeros(maxLen, dModel);
    for (let pos = 0; pos < maxLen; pos++) {
      for (let i = 0; i < dModel; i++) {
        const angle = pos / Math.pow(10000, (2 * Math.floor(i / 2)) / dModel);
        this.pe[pos]![i] = i % 2 === 0 ? Math.sin(angle) : Math.cos(angle);
      }
    }
  }

  forward(x: Matrix): Matrix {
    // x: (seq_len, d_model)，加上前 seq_len 行的位置编码
    return add(x, sliceRows(this.pe, 0, x.length));
  }
}

// ─── 4. 编码器层与解码器层（论文 §3.1 图 1）─────────────────────────

class EncoderLayer {
  private readonly selfAttn: MultiHeadAttention;
  private readonly ffn: PositionWiseFeedForward;

  constructor(dModel: number, numHeads: number, dFf: number, _dropout = 0.1) {
    this.selfAttn = new MultiHeadAttention(dModel, numHeads);
    this.ffn = new PositionWiseFeedForward(dModel, dFf, _dropout);
  }

  forward(x: Matrix, mask?: Matrix): Matrix {
    // 自注意力 + 残差连接（教学版略去 LayerNorm）
    const attnOut = this.selfAttn.forward(x, x, x, mask);
    const residual1 = add(x, attnOut);
    // 前馈 + 残差连接
    return add(residual1, this.ffn.forward(residual1));
  }
}

class DecoderLayer {
  private readonly selfAttn: MultiHeadAttention;
  private readonly crossAttn: MultiHeadAttention;
  private readonly ffn: PositionWiseFeedForward;

  constructor(dModel: number, numHeads: number, dFf: number, _dropout = 0.1) {
    this.selfAttn = new MultiHeadAttention(dModel, numHeads);
    this.crossAttn = new MultiHeadAttention(dModel, numHeads);
    this.ffn = new PositionWiseFeedForward(dModel, dFf, _dropout);
  }

  forward(x: Matrix, encoderOutput: Matrix, srcMask?: Matrix, tgtMask?: Matrix): Matrix {
    // 1. 掩码自注意力（tgt_mask 防止「偷看未来」）
    const selfOut = this.selfAttn.forward(x, x, x, tgtMask);
    const residual1 = add(x, selfOut);
    // 2. 交叉注意力：Q 来自解码器，K/V 来自编码器输出
    const crossOut = this.crossAttn.forward(residual1, encoderOutput, encoderOutput, srcMask);
    const residual2 = add(residual1, crossOut);
    // 3. 前馈 + 残差
    return add(residual2, this.ffn.forward(residual2));
  }
}

// ─── 5. 完整 Transformer（编码器-解码器）─────────────────────────────

class Transformer {
  private readonly encoder: EncoderLayer[];
  private readonly decoder: DecoderLayer[];
  private readonly posEncoding: PositionalEncoding;
  readonly dModel: number;

  constructor(
    _srcVocabSize: number,
    _tgtVocabSize: number,
    dModel: number,
    numLayers: number,
    numHeads: number,
    dFf: number,
    _dropout = 0.1,
    _maxLen = 5000,
  ) {
    this.dModel = dModel;
    this.posEncoding = new PositionalEncoding(dModel, _maxLen);
    this.encoder = Array.from({ length: numLayers }, () => new EncoderLayer(dModel, numHeads, dFf, _dropout));
    this.decoder = Array.from({ length: numLayers }, () => new DecoderLayer(dModel, numHeads, dFf, _dropout));
  }

  /** 生成掩码：src_mask 全 1；tgt_mask 为下三角（因果掩码） */
  generateMask(srcSeqLen: number, tgtSeqLen: number): { srcMask: Matrix; tgtMask: Matrix } {
    const srcMask = Array.from({ length: srcSeqLen }, () => Array<number>(srcSeqLen).fill(1));
    const tgtMask = zeros(tgtSeqLen, tgtSeqLen);
    for (let i = 0; i < tgtSeqLen; i++) {
      for (let j = 0; j <= i; j++) tgtMask[i]![j] = 1; // 只能看到自己及之前的位置
    }
    return { srcMask, tgtMask };
  }

  forward(src: Matrix, tgt: Matrix): Matrix {
    const { srcMask, tgtMask } = this.generateMask(src.length, tgt.length);
    // 编码器：位置编码 + N 层 EncoderLayer
    let encOut = this.posEncoding.forward(src);
    for (const layer of this.encoder) {
      encOut = layer.forward(encOut, srcMask);
    }
    // 解码器：位置编码 + N 层 DecoderLayer（含交叉注意力）
    let decOut = this.posEncoding.forward(tgt);
    for (const layer of this.decoder) {
      decOut = layer.forward(decOut, encOut, srcMask, tgtMask);
    }
    return decOut;
  }
}

// ─── 演示：随机输入跑通前向传播，验证张量形状 ────────────────────────

function demo() {
  const dModel = 8;
  const srcSeqLen = 5;
  const tgtSeqLen = 4;

  const model = new Transformer(
    100,  // src_vocab_size（教学版：词表大小仅用于参数说明）
    100,  // tgt_vocab_size
    dModel,
    2,   // num_layers
    4,   // num_heads
    16,  // d_ff
  );

  const src = randn(srcSeqLen, dModel);
  const tgt = randn(tgtSeqLen, dModel);

  const output = model.forward(src, tgt);
  assertShape(output, "Transformer 输出", tgtSeqLen, dModel);
  console.log("✓ 前向传播完成，输出形状正确：", `${output.length} x ${output[0]?.length}`);
  console.log("\n这就是 Transformer 的完整骨架——多头注意力、位置编码、");
  console.log("残差连接、编码器-解码器。真实模型在此基础上增加了：");
  console.log("LayerNorm、词嵌入层、输出投影层(softmax 预测下一个 token)、dropout。");
}

demo();
