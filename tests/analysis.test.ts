import { describe, it, expect } from 'vitest';
import { analyzeRoll } from '../src/core/solver';
import { getAnalysis, analysisMetrics } from '../src/core/analysis';
import { approveJoin } from '../src/core/actions';
import { defaultState } from '../src/core/state';
import { multiSolution12 } from './fixtures';

describe('成卷分析集中计算与缓存', () => {
  it('同一状态对象只算一轮，直接沿用结果', () => {
    const s = defaultState();
    const before = analysisMetrics.computedRounds;
    const a1 = getAnalysis(s);
    const a2 = getAnalysis(s);
    expect(a2).toBe(a1);
    expect(analysisMetrics.computedRounds).toBe(before + 1);
  });

  it('核定清单一变即采用新结果', () => {
    const s = defaultState();
    const a1 = getAnalysis(s);
    const approved = approveJoin(s, '1-R', '3-L').state;
    const a2 = getAnalysis(approved);
    expect(a2).not.toBe(a1);
    expect(a2.walk.openEnd).toBe('3-R');
    // 撤销（回到无核定的另一状态对象）同样触发新一轮
    const undone = { ...approved, joins: [] };
    const a3 = getAnalysis(undone);
    expect(a3).not.toBe(a2);
    expect(a3.walk.openEnd).toBe('1-R');
  });

  it('胶片条件一变即采用新结果', () => {
    const s = defaultState();
    const a1 = getAnalysis(s);
    const edited = {
      ...s,
      segments: s.segments.map((x) =>
        x.id === 3 ? { ...x, marksL: '' } : x,
      ),
    };
    const a2 = getAnalysis(edited);
    expect(a2).not.toBe(a1);
    expect(a2.candidates).toHaveLength(0);
    // 卷首/卷尾指定变化也算胶片条件变化
    const reheaded = { ...s, reelTail: '4-L' as const };
    expect(getAnalysis(reheaded)).not.toBe(a2);
  });

  it('核定接缝时直接查询本轮分析，不再触发新一轮计算', () => {
    const s = defaultState();
    getAnalysis(s); // 渲染已算出本轮结果
    const before = analysisMetrics.computedRounds;
    const ok = approveJoin(s, '1-R', '3-L');
    expect(ok.error).toBeUndefined();
    const bad = approveJoin(s, '1-R', '2-L');
    expect(bad.error).toMatch(/冲突/);
    expect(bad.state).toBe(s); // 拒绝时保留原状态（含已核定接缝与指引）
    expect(analysisMetrics.computedRounds).toBe(before);
  });
});

describe('接缝能否出现在完整拼法中（seamViable）', () => {
  it('示例胶片：正解接缝可查，死路接缝不可查', () => {
    const a = getAnalysis(defaultState());
    // 唯一完整拼法 S1→S3→S2→S4 上的三条接缝
    expect(a.seamViable('1-R', '3-L')).toBe(true);
    expect(a.seamViable('3-R', '2-L')).toBe(true);
    expect(a.seamViable('2-R', '4-L')).toBe(true);
    // 与端顺序无关
    expect(a.seamViable('3-L', '1-R')).toBe(true);
    // 1-R↔2-L 有共同记号 A 但会把 S3 晾在链外：不能出现在任何完整拼法中
    expect(a.seamViable('1-R', '2-L')).toBe(false);
    // 无共同记号 / 同段自接 / 卷首卷尾端均不可查
    expect(a.seamViable('1-R', '4-L')).toBe(false);
    expect(a.seamViable('1-L', '3-R')).toBe(false);
    expect(a.seamViable('1-R', '1-L')).toBe(false);
  });

  it('新核定登记后，后续查询以新核定清单为准', () => {
    let s = defaultState();
    s = approveJoin(s, '1-R', '3-L').state;
    const a = getAnalysis(s);
    expect(a.seamViable('3-R', '2-L')).toBe(true);
    // 3-R↔4-L 有共同记号 Y，但接上后 S2 无法入链
    expect(a.seamViable('3-R', '4-L')).toBe(false);
  });
});

describe('12 段多拼法胶片的一轮分析', () => {
  it('可解、给出一条完整拼法、列全第一断口的 20 个可行对接端', () => {
    const a = analyzeRoll(multiSolution12());
    expect(a.solvable).toBe(true);
    expect(a.example).not.toBeNull();
    expect(a.example!.placements).toHaveLength(12);
    expect(a.example!.placements[0].segmentId).toBe(1);
    expect(a.example!.placements[11].segmentId).toBe(12);
    expect(a.walk.openEnd).toBe('1-R');
    // S2..S11 的左右端全部可行（10 段 × 2 端），S12 的两端不可行
    expect(a.candidates).toHaveLength(20);
    expect(a.candidates.map((c) => c.end)).toContain('7-R');
    expect(a.candidates.every((c) => !c.end.startsWith('12-'))).toBe(true);
  });

  it('每轮分析的摆放转移检查次数 ≤ O(n²·2ⁿ)', () => {
    const a = analyzeRoll(multiSolution12());
    const n = 12;
    // 前向 + 后向两趟 DP，每趟每个状态至多 2n 次转移检查
    expect(a.stats.transitions).toBeLessThanOrEqual(4 * n * n * 2 ** n);
    //  sanity：确实做了实质工作（不是空跑）
    expect(a.stats.transitions).toBeGreaterThan(100000);
  });

  it('多拼法下接缝查询与核定、撤销链路一致', () => {
    const s = multiSolution12();
    const a = getAnalysis(s);
    expect(a.seamViable('1-R', '5-R')).toBe(true);
    // 1-R↔12-L 记号相容，但 S12 之后还有 10 段无处安放
    expect(a.seamViable('1-R', '12-L')).toBe(false);

    const ok = approveJoin(s, '1-R', '5-R');
    expect(ok.error).toBeUndefined();
    const bad = approveJoin(s, '1-R', '12-L');
    expect(bad.error).toMatch(/冲突/);
    expect(bad.state.joins).toHaveLength(0);

    // 登记后断口推进到 5-L，候选变为 18 个（少掉 S5 两端）
    const a2 = getAnalysis(ok.state);
    expect(a2.walk.openEnd).toBe('5-L');
    expect(a2.candidates).toHaveLength(18);
    // 撤销后回到 20 个候选
    const a3 = getAnalysis({ ...ok.state, joins: [] });
    expect(a3.walk.openEnd).toBe('1-R');
    expect(a3.candidates).toHaveLength(20);
  });
});
