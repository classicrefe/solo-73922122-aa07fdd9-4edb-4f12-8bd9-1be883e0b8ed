import type { FilmState } from './types';
import { analyzeRoll, type RollAnalysis } from './solver';

/**
 * 成卷分析缓存：同一版「胶片条件 + 核定清单」只算一轮。
 *
 * 应用内所有状态变更（改记号/方向/卷首卷尾、核定/撤销接缝、增删段）
 * 都是不可变更新——产生新的 FilmState 对象；而点选/取消选中断端
 * 只动视图选中态、不动状态。因此以状态对象引用作缓存键即可保证：
 * - 选中态变化、拒绝核定（返回原状态对象）→ 命中缓存，直接沿用结果；
 * - 胶片条件或核定清单一变 → 新对象，自动重算，画布/指引/核定都用新结果。
 */
const cache = new WeakMap<FilmState, RollAnalysis>();

export const analysisMetrics = {
  /** 实际执行过的成卷分析轮数（测试与调试用） */
  computedRounds: 0,
};

/** 取该状态的成卷分析结果；同一状态对象只计算一轮，之后直接沿用 */
export function getAnalysis(state: FilmState): RollAnalysis {
  const hit = cache.get(state);
  if (hit) return hit;
  const analysis = analyzeRoll(state);
  analysisMetrics.computedRounds += 1;
  cache.set(state, analysis);
  return analysis;
}

export type { RollAnalysis };
