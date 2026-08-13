/**
 * 第 8 章公共文本工具：零依赖纯函数。
 *
 * - isCjk / approxTokenLen：中英文混合的 Token 估算（对应原书 _is_cjk / _approx_token_len）
 * - tokenize：分词（英文小写单词 + 中文二元组），供词法评分与哈希嵌入使用
 * - hashString：FNV-1a 哈希，供哈希嵌入（hashing trick）的桶定位
 * - clamp01：把任意数值钳制到 [0, 1]（重要性打分常用）
 */

/** 判断字符是否为 CJK（中日韩统一表意文字及其扩展/兼容区） */
export function isCjk(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return (
    (code >= 0x4e00 && code <= 0x9fff) || // CJK 统一汉字
    (code >= 0x3400 && code <= 0x4dbf) || // CJK 扩展 A
    (code >= 0x20000 && code <= 0x2a6df) || // CJK 扩展 B
    (code >= 0x2a700 && code <= 0x2b73f) || // CJK 扩展 C
    (code >= 0x2b740 && code <= 0x2b81f) || // CJK 扩展 D
    (code >= 0x2b820 && code <= 0x2ceaf) || // CJK 扩展 E
    (code >= 0xf900 && code <= 0xfaff) // CJK 兼容汉字
  );
}

/**
 * 近似估计 Token 长度（对应原书 _approx_token_len）：
 * CJK 字符按 1 token 计，其余按空白分词计数。
 * 分块大小控制依赖这个估算——它不精确，但对教学场景足够。
 */
export function approxTokenLen(text: string): number {
  let cjk = 0;
  for (const ch of text) {
    if (isCjk(ch)) cjk += 1;
  }
  const nonCjkTokens = text.split(/\s+/).filter((t) => t.length > 0).length;
  return cjk + nonCjkTokens;
}

/**
 * 分词：英文/数字单词转小写；连续 CJK 片段拆成二元组（bigram）。
 * 例："Python编程" → ["python", "编程"]；"机器学习" → ["机器", "器学", "学习"]
 * 说明：中文没有天然词边界，二元组是最小成本的近似（教学用；
 * 生产场景应使用真正的分词器或直接交给嵌入模型）。
 */
export function tokenize(text: string): string[] {
  const terms: string[] = [];
  const lowered = text.toLowerCase();

  // 1) ASCII 单词（字母、数字）
  const wordPattern = /[a-z0-9]+/g;
  let m: RegExpExecArray | null;
  while ((m = wordPattern.exec(lowered)) !== null) {
    terms.push(m[0]);
  }

  // 2) 连续 CJK 片段拆二元组（单字片段保留原字）
  let run = "";
  const flush = (): void => {
    if (run.length >= 2) {
      for (let i = 0; i < run.length - 1; i++) {
        terms.push(run.slice(i, i + 2));
      }
    } else if (run.length === 1) {
      terms.push(run);
    }
    run = "";
  };
  for (const ch of lowered) {
    if (isCjk(ch)) {
      run += ch;
    } else {
      flush();
    }
  }
  flush();
  return terms;
}

/** FNV-1a 32 位字符串哈希（确定性，跨进程稳定，用于哈希嵌入的桶定位） */
export function hashString(str: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** 把数值钳制到 [0, 1] 区间（重要性评分常用） */
export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
