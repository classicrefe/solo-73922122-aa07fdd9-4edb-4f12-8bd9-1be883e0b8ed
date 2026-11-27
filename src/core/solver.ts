import type {
  FilmState,
  Segment,
  Side,
  EndId,
  Placement,
  Solution,
} from './types';
import { endId, parseEndId } from './types';
import { shareMark, markSetAt, marksAt } from './marks';

const opposite = (s: Side): Side => (s === 'L' ? 'R' : 'L');

/**
 * 朝向是否符合该段允许的放映方向。
 *
 * 统一语义（与 placementEnds 配套）：
 * - 胶片按原始方向（未翻转）过机时，片首先出、片尾后出；
 * - reversed=true 表示把该段物理翻转：原本的片尾端先过机（朝整卷卷首），
 *   银幕上的放映顺序与原始相反。
 *
 * 判定：仅正向 → 不能翻转；仅反向 → 必须翻转；双向 → 均可。
 */
export function orientationAllowed(seg: Segment, reversed: boolean): boolean {
  if (seg.mode === 'both') return true;
  // reversed=true：物理翻转后过机，放映顺序与原始相反
  if (seg.mode === 'forward') return !reversed; // 仅正向：禁止翻转
  return reversed; // 仅反向：必须翻转
}

/**
 * 依据 headSide 与摆放朝向，算出朝卷首 / 卷尾的物理端。
 *
 * reversed=false（正向摆放）：片首先出，片首端 headSide 朝整卷卷首；
 * reversed=true（翻转摆放）：片尾先出，headSide 朝整卷卷尾。
 */
function placementEnds(
  seg: Segment,
  reversed: boolean,
): { upstreamSide: Side; downstreamSide: Side } {
  const upstream = reversed ? opposite(seg.headSide) : seg.headSide;
  return { upstreamSide: upstream, downstreamSide: opposite(upstream) };
}

interface PartnerMap {
  /** endId -> 与之核定相接的另一端 */
  map: Map<EndId, EndId>;
}

function buildPartnerMap(joins: { a: EndId; b: EndId }[]): PartnerMap {
  // 同一端出现在多条接缝里属于非法配置；保留最后一条映射，
  // 求解器随后会因结构矛盾返回无解（UI 层的 checkJoin 会提前拦截）。
  const map = new Map<EndId, EndId>();
  for (const j of joins) {
    map.set(j.a, j.b);
    map.set(j.b, j.a);
  }
  return { map };
}

export interface SolveResult {
  solvable: boolean;
  solutions: Solution[];
  /** 不可解的原因（供提示用） */
  reason?: string;
}

const SOLUTION_CAP = 500;

/**
 * 成卷条件的静态检查；返回 null 表示通过，否则为不可解原因。
 * 检查项与消息文案保持原有规则不变。
 */
function validateState(state: FilmState): string | null {
  const segs = state.segments;
  if (segs.length < 2) {
    return '至少需要 2 段胶片。';
  }
  if (!state.reelHead || !state.reelTail) {
    return '请先指定整卷的卷首端与卷尾端。';
  }

  const segById = new Map<number, Segment>();
  for (const s of segs) segById.set(s.id, s);

  const head = parseEndId(state.reelHead);
  const tail = parseEndId(state.reelTail);
  if (!segById.get(head.segmentId) || !segById.get(tail.segmentId)) {
    return '卷首/卷尾端无效。';
  }
  if (head.segmentId === tail.segmentId && segs.length > 1) {
    return '多段胶片的卷首与卷尾不能在同一段上。';
  }

  const { map: partner } = buildPartnerMap(state.joins);

  // 核定接缝的硬性结构检查：同段自接、无共同记号
  for (const j of state.joins) {
    const a = parseEndId(j.a);
    const b = parseEndId(j.b);
    if (a.segmentId === b.segmentId) {
      return `核定接缝 ${j.a} ↔ ${j.b} 位于同一段胶片上，无法接片。`;
    }
    const sa = segById.get(a.segmentId)!;
    const sb = segById.get(b.segmentId)!;
    if (!shareMark(sa, a.side, sb, b.side)) {
      return `核定接缝 ${j.a} ↔ ${j.b} 两端没有共同记号。`;
    }
  }

  // 卷首端既不能有核定接缝，也不能被接片进入（它是链的起点）
  if (partner.has(state.reelHead)) {
    return '卷首端不能参与接缝。';
  }
  // 卷尾端不能有核定接缝；但末段通过自由接片进入卷尾端是正常拼法
  if (partner.has(state.reelTail)) {
    return '卷尾端不能参与核定接缝。';
  }
  return null;
}

/**
 * 一轮成卷分析的 DP 表。
 *
 * 状态 = (已用段集合 mask, 链末段 i, 链末段朝向 o)，共 O(n·2ⁿ) 个；
 * 转移 = 在链尾再摆放一段（遵守记号相容、放映方向、核定接缝强制/占用规则），
 * 每个状态至多 2n 条转移，全部转移检查至多 O(n²·2ⁿ) 次。
 *
 * - reachable：从卷首出发可达（前向一遍，mask 递增）；
 * - canFinish：从该状态能走完到卷尾（后向一遍，mask 递减）；
 * - edgeGood：「既可达又能完结」的摆放转移 —— 即出现在至少一种完整拼法中的接缝。
 */
interface DpTables {
  n: number;
  segIdx: Map<number, number>;
  reachable: Uint8Array;
  canFinish: Uint8Array;
  edgeGood: Uint8Array;
  oriUp: Int32Array;
  oriDown: Int32Array;
  oriByUp: Int32Array;
  oriByDown: Int32Array;
  headSegIdx: number;
  transitions: number;
  stateId(mask: number, i: number, o: number): number;
  forEachTransition(
    mask: number,
    i: number,
    o: number,
    cb: (j: number, o2: number) => void,
  ): void;
  placementOf(i: number, o: number): Placement;
}

/** 运行一轮 DP（调用方须先通过 validateState） */
function computeTables(state: FilmState): DpTables {
  const segs = state.segments;
  const n = segs.length;
  const segIdx = new Map<number, number>();
  segs.forEach((s, i) => segIdx.set(s.id, i));

  const head = parseEndId(state.reelHead!);
  const tail = parseEndId(state.reelTail!);

  // 端索引：段下标*2 + (R?1:0)
  const endCount = 2 * n;
  const endIndex = (i: number, side: Side): number =>
    i * 2 + (side === 'R' ? 1 : 0);
  const sideOfIdx = (e: number): Side => ((e & 1) === 0 ? 'L' : 'R');

  // 端与端的记号相容矩阵
  const compat = new Uint8Array(endCount * endCount);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      for (let si = 0; si < 2; si++) {
        for (let sj = 0; sj < 2; sj++) {
          if (
            shareMark(
              segs[i],
              si === 0 ? 'L' : 'R',
              segs[j],
              sj === 0 ? 'L' : 'R',
            )
          ) {
            compat[(i * 2 + si) * endCount + (j * 2 + sj)] = 1;
          }
        }
      }
    }
  }

  // 每个 (段, 朝向) 的合法性，以及朝卷首 / 朝卷尾的端
  const oriAllowed = new Uint8Array(n * 2);
  const oriUp = new Int32Array(n * 2);
  const oriDown = new Int32Array(n * 2);
  for (let i = 0; i < n; i++) {
    for (let o = 0; o < 2; o++) {
      const reversed = o === 1;
      oriAllowed[i * 2 + o] = orientationAllowed(segs[i], reversed) ? 1 : 0;
      const { upstreamSide, downstreamSide } = placementEnds(segs[i], reversed);
      oriUp[i * 2 + o] = endIndex(i, upstreamSide);
      oriDown[i * 2 + o] = endIndex(i, downstreamSide);
    }
  }
  // 反查：以某端为朝卷首端 / 朝卷尾端的合法朝向（至多一个，不存在为 -1）
  const oriByUp = new Int32Array(endCount).fill(-1);
  const oriByDown = new Int32Array(endCount).fill(-1);
  for (let i = 0; i < n; i++) {
    for (let o = 0; o < 2; o++) {
      if (!oriAllowed[i * 2 + o]) continue;
      oriByUp[oriUp[i * 2 + o]] = o;
      oriByDown[oriDown[i * 2 + o]] = o;
    }
  }

  // 核定接缝的端配对（端索引级）
  const partner = new Int32Array(endCount).fill(-1);
  for (const j of state.joins) {
    const a = parseEndId(j.a);
    const b = parseEndId(j.b);
    const ia = segIdx.get(a.segmentId);
    const ib = segIdx.get(b.segmentId);
    if (ia === undefined || ib === undefined) continue; // 防御：端已随段删除
    partner[endIndex(ia, a.side)] = endIndex(ib, b.side);
    partner[endIndex(ib, b.side)] = endIndex(ia, a.side);
  }

  const headSegIdx = segIdx.get(head.segmentId)!;
  const headEnd = endIndex(headSegIdx, head.side);
  const tailEnd = endIndex(segIdx.get(tail.segmentId)!, tail.side);

  const maskCount = 1 << n;
  const full = maskCount - 1;
  const stateId = (mask: number, i: number, o: number): number =>
    (mask * n + i) * 2 + o;
  const reachable = new Uint8Array(maskCount * n * 2);
  const canFinish = new Uint8Array(maskCount * n * 2);
  // 「出现在至少一种完整拼法中」的摆放转移：(i*2+o) * 2n + (j*2+o2)
  const edgeGood = new Uint8Array(n * 2 * n * 2);

  let transitions = 0;

  /**
   * 枚举状态 (mask, i, o) 的全部合法摆放转移。
   * 规则与原回溯求解器一致：
   * - 链末端已有核定接缝 → 强制接到核定端（朝向须让核定端朝卷首）；
   * - 否则自由接下一段：该端的朝卷首端不能已核定给别人，且记号相容。
   */
  function forEachTransition(
    mask: number,
    i: number,
    o: number,
    cb: (j: number, o2: number) => void,
  ): void {
    const down = oriDown[i * 2 + o];
    const forced = partner[down];
    if (forced >= 0) {
      const j = forced >> 1;
      if (mask & (1 << j)) return;
      for (let o2 = 0; o2 < 2; o2++) {
        transitions++;
        if (!oriAllowed[j * 2 + o2]) continue;
        if (oriUp[j * 2 + o2] !== forced) continue;
        cb(j, o2);
      }
      return;
    }
    for (let j = 0; j < n; j++) {
      if (mask & (1 << j)) continue;
      for (let o2 = 0; o2 < 2; o2++) {
        transitions++;
        if (!oriAllowed[j * 2 + o2]) continue;
        const up = oriUp[j * 2 + o2];
        if (partner[up] >= 0) continue; // 该端已核定给别的端
        if (!compat[down * endCount + up]) continue;
        cb(j, o2);
      }
    }
  }

  // 前向：从卷首可达。首段必须是卷首所在段，且朝卷首端就是卷首端。
  for (let o = 0; o < 2; o++) {
    if (oriAllowed[headSegIdx * 2 + o] && oriUp[headSegIdx * 2 + o] === headEnd) {
      reachable[stateId(1 << headSegIdx, headSegIdx, o)] = 1;
    }
  }
  // mask 的真子集数值上必小于 mask，单趟递增即可完成松弛
  for (let mask = 1; mask < maskCount; mask++) {
    for (let i = 0; i < n; i++) {
      if (!(mask & (1 << i))) continue;
      for (let o = 0; o < 2; o++) {
        if (!reachable[stateId(mask, i, o)]) continue;
        forEachTransition(mask, i, o, (j, o2) => {
          reachable[stateId(mask | (1 << j), j, o2)] = 1;
        });
      }
    }
  }

  // 后向：能走完到卷尾；同时标记「可达且能完结」的摆放转移
  for (let i = 0; i < n; i++) {
    for (let o = 0; o < 2; o++) {
      canFinish[stateId(full, i, o)] = oriDown[i * 2 + o] === tailEnd ? 1 : 0;
    }
  }
  for (let mask = full - 1; mask >= 1; mask--) {
    for (let i = 0; i < n; i++) {
      if (!(mask & (1 << i))) continue;
      for (let o = 0; o < 2; o++) {
        let ok = 0;
        const fromReachable = reachable[stateId(mask, i, o)] === 1;
        forEachTransition(mask, i, o, (j, o2) => {
          if (canFinish[stateId(mask | (1 << j), j, o2)]) {
            ok = 1;
            if (fromReachable) {
              edgeGood[(i * 2 + o) * n * 2 + (j * 2 + o2)] = 1;
            }
          }
        });
        canFinish[stateId(mask, i, o)] = ok;
      }
    }
  }

  const placementOf = (i: number, o: number): Placement => ({
    segmentId: segs[i].id,
    reversed: o === 1,
    upstreamSide: sideOfIdx(oriUp[i * 2 + o]),
    downstreamSide: sideOfIdx(oriDown[i * 2 + o]),
  });

  return {
    n,
    segIdx,
    reachable,
    canFinish,
    edgeGood,
    oriUp,
    oriDown,
    oriByUp,
    oriByDown,
    headSegIdx,
    transitions,
    stateId,
    forEachTransition,
    placementOf,
  };
}

/** 沿已核定接缝，从卷首出发，得到当前已锁定的拼链 */
export interface PrefixWalk {
  /** 从卷首段开始，按核定接缝串起的摆放序列 */
  chain: Placement[];
  /** 链末朝卷尾的端（待接断口）；整卷已闭合时为 null */
  openEnd: EndId | null;
  /** 无法走出链的原因（如配置缺失、核定结构成环等） */
  error?: string;
}

export function walkApprovedPrefix(state: FilmState): PrefixWalk {
  if (!state.reelHead || !state.reelTail) {
    return { chain: [], openEnd: null, error: '请先指定卷首端与卷尾端。' };
  }
  const segById = new Map<number, Segment>();
  for (const s of state.segments) segById.set(s.id, s);

  const { map: partner } = buildPartnerMap(state.joins);
  const head = parseEndId(state.reelHead);
  const headSeg = segById.get(head.segmentId);
  if (!headSeg) return { chain: [], openEnd: null, error: '卷首端无效。' };

  const chain: Placement[] = [];
  const visited = new Set<number>();
  let curSeg: Segment | undefined = headSeg;
  let entrySide: Side | null = head.side; // 本段朝卷首一侧的端

  while (curSeg && entrySide) {
    if (visited.has(curSeg.id)) {
      return { chain, openEnd: null, error: '核定接缝形成了环，无法成卷。' };
    }
    visited.add(curSeg.id);

    let reversed: boolean | null = null;
    for (const r of [false, true]) {
      const { upstreamSide } = placementEnds(curSeg, r);
      if (upstreamSide === entrySide && orientationAllowed(curSeg, r)) {
        reversed = r;
        break;
      }
    }
    if (reversed === null) {
      return {
        chain,
        openEnd: null,
        error: `段 S${curSeg.id} 的放映方向不允许当前朝向。`,
      };
    }

    const { upstreamSide, downstreamSide } = placementEnds(curSeg, reversed);
    chain.push({ segmentId: curSeg.id, reversed, upstreamSide, downstreamSide });

    const downId = endId(curSeg.id, downstreamSide);
    if (downId === state.reelTail) {
      return { chain, openEnd: null }; // 已到卷尾
    }
    const next = partner.get(downId);
    if (!next) {
      return { chain, openEnd: downId }; // 第一处待接断口
    }
    const np = parseEndId(next);
    curSeg = segById.get(np.segmentId);
    entrySide = np.side;
  }

  return { chain, openEnd: null, error: '核定接缝指向了无效的端。' };
}

export interface CandidateJoin {
  /** 可对接的端 */
  end: EndId;
  /** 对接所用的共同记号 */
  viaMarks: string[];
}

/**
 * 一轮成卷分析的完整结果。
 * 同一版「胶片条件 + 核定清单」只需计算一次，
 * 画布、指引与核定查询全部从本结果读取。
 */
export interface RollAnalysis {
  /** 当前条件 + 核定清单下，整卷是否能拼成 */
  solvable: boolean;
  /** 不可解的原因（供提示用） */
  reason?: string;
  /** 沿已核定接缝从卷首走出的链与第一处待接断口 */
  walk: PrefixWalk;
  /** 第一处待接断口的全部可行对接端（保留全部核定且仍能拼完整卷） */
  candidates: CandidateJoin[];
  /** 有解时给出一条完整拼法 */
  example: Solution | null;
  /** 该接缝能否出现在至少一种（保留全部已核定接缝的）完整拼法中 */
  seamViable(a: EndId, b: EndId): boolean;
  /** 本轮分析规模统计：摆放转移检查次数，上界 O(n²·2ⁿ) */
  stats: { segments: number; states: number; transitions: number };
}

/**
 * 对同一版「胶片条件 + 核定清单」运行一轮成卷分析：
 * 可解性、第一断口可行对接端、一条完整拼法、接缝可查性一次算齐。
 *
 * 摆放转移检查次数 ≤ 2·n·2ⁿ·2n = O(n²·2ⁿ)（前向 + 后向两趟 DP），
 * 候选枚举与拼法重建只再贡献 O(n²) 次。
 */
export function analyzeRoll(state: FilmState): RollAnalysis {
  const walk = walkApprovedPrefix(state);
  const segs = state.segments;
  const n = segs.length;

  const invalid = validateState(state);
  if (invalid !== null) {
    return {
      solvable: false,
      reason: invalid,
      walk,
      candidates: [],
      example: null,
      seamViable: () => false,
      stats: { segments: n, states: 0, transitions: 0 },
    };
  }

  const dp = computeTables(state);
  const full = (1 << n) - 1;

  let solvable = false;
  for (let i = 0; i < n && !solvable; i++) {
    for (let o = 0; o < 2; o++) {
      if (
        dp.reachable[dp.stateId(full, i, o)] &&
        dp.canFinish[dp.stateId(full, i, o)]
      ) {
        solvable = true;
        break;
      }
    }
  }

  // 一条完整拼法：从卷首出发，每步沿「能完结」的转移走，必然到达卷尾
  let example: Solution | null = null;
  if (solvable) {
    const placements: Placement[] = [];
    let mask = 1 << dp.headSegIdx;
    let cur = -1;
    for (let o = 0; o < 2; o++) {
      if (
        dp.reachable[dp.stateId(mask, dp.headSegIdx, o)] &&
        dp.canFinish[dp.stateId(mask, dp.headSegIdx, o)]
      ) {
        cur = o;
        break;
      }
    }
    placements.push(dp.placementOf(dp.headSegIdx, cur));
    let i = dp.headSegIdx;
    let o = cur;
    while (mask !== full) {
      let advanced = false;
      dp.forEachTransition(mask, i, o, (j, o2) => {
        if (advanced) return;
        if (!dp.canFinish[dp.stateId(mask | (1 << j), j, o2)]) return;
        placements.push(dp.placementOf(j, o2));
        mask |= 1 << j;
        i = j;
        o = o2;
        advanced = true;
      });
      if (!advanced) break; // 防御：solvable 为真时不会发生
    }
    example = { placements };
  }

  // 第一处待接断口的可行对接端：从已核定链的链末状态出发，
  // 凡「转移后仍能走完到卷尾」的端全部列出（与原 isSolvable 试接判定等价）。
  const candidates: CandidateJoin[] = [];
  if (walk.openEnd && walk.chain.length > 0) {
    let chainMask = 0;
    for (const p of walk.chain) chainMask |= 1 << dp.segIdx.get(p.segmentId)!;
    const lastP = walk.chain[walk.chain.length - 1];
    const li = dp.segIdx.get(lastP.segmentId)!;
    const lo = lastP.reversed ? 1 : 0;

    const goodEnds = new Set<number>(); // 端索引
    dp.forEachTransition(chainMask, li, lo, (j, o2) => {
      if (dp.canFinish[dp.stateId(chainMask | (1 << j), j, o2)]) {
        goodEnds.add(dp.oriUp[j * 2 + o2]);
      }
    });

    const open = parseEndId(walk.openEnd);
    const openSeg = segs[dp.segIdx.get(open.segmentId)!];
    for (let j = 0; j < n; j++) {
      for (const side of ['L', 'R'] as Side[]) {
        const e = j * 2 + (side === 'R' ? 1 : 0);
        if (!goodEnds.has(e)) continue;
        candidates.push({
          end: endId(segs[j].id, side),
          viaMarks: sharedMarksList(openSeg, open.side, segs[j], side),
        });
      }
    }
  }

  // 接缝可查性：接缝 (a,b) 能出现在至少一种完整拼法中
  // ⟺ 存在一条「可达且能完结」的摆放转移跨过它（两个方向任取其一）。
  const seamViable = (a: EndId, b: EndId): boolean => {
    if (!solvable) return false;
    const dir = (down: EndId, up: EndId): boolean => {
      const d = parseEndId(down);
      const u = parseEndId(up);
      const di = dp.segIdx.get(d.segmentId);
      const ui = dp.segIdx.get(u.segmentId);
      if (di === undefined || ui === undefined || di === ui) return false;
      const o = dp.oriByDown[di * 2 + (d.side === 'R' ? 1 : 0)];
      const o2 = dp.oriByUp[ui * 2 + (u.side === 'R' ? 1 : 0)];
      if (o < 0 || o2 < 0) return false;
      return dp.edgeGood[(di * 2 + o) * dp.n * 2 + (ui * 2 + o2)] === 1;
    };
    return dir(a, b) || dir(b, a);
  };

  return {
    solvable,
    reason: solvable ? undefined : '当前条件下无法拼成完整一卷。',
    walk,
    candidates,
    example,
    seamViable,
    stats: {
      segments: n,
      states: (1 << n) * n * 2,
      transitions: dp.transitions,
    },
  };
}

/**
 * 判定在给定状态下，整卷是否存在一条
 * 「卷首 → …（每段恰好一次、核定接缝全部保留）… → 卷尾」的拼法，
 * 并枚举至多 limit 条完整拼法。
 *
 * 实现：先跑一轮 DP（见 analyzeRoll），随后只在「能完结」的转移上枚举，
 * 枚举开销与输出条数成正比，不再做无效回溯。
 */
export function solve(state: FilmState, limit = SOLUTION_CAP): SolveResult {
  const invalid = validateState(state);
  if (invalid !== null) {
    return { solvable: false, solutions: [], reason: invalid };
  }

  const dp = computeTables(state);
  const n = dp.n;
  const full = (1 << n) - 1;
  const solutions: Solution[] = [];
  const path: Placement[] = [];

  function dfs(mask: number, i: number, o: number): void {
    if (solutions.length >= limit) return;
    if (mask === full) {
      // canFinish 不变量保证此时链末端就是卷尾端
      solutions.push({ placements: path.map((p) => ({ ...p })) });
      return;
    }
    dp.forEachTransition(mask, i, o, (j, o2) => {
      if (solutions.length >= limit) return;
      if (!dp.canFinish[dp.stateId(mask | (1 << j), j, o2)]) return;
      path.push(dp.placementOf(j, o2));
      dfs(mask | (1 << j), j, o2);
      path.pop();
    });
  }

  for (let o = 0; o < 2; o++) {
    const start = dp.stateId(1 << dp.headSegIdx, dp.headSegIdx, o);
    if (dp.reachable[start] && dp.canFinish[start]) {
      path.push(dp.placementOf(dp.headSegIdx, o));
      dfs(1 << dp.headSegIdx, dp.headSegIdx, o);
      path.pop();
    }
  }

  return {
    solvable: solutions.length > 0,
    solutions,
    reason: solutions.length ? undefined : '当前条件下无法拼成完整一卷。',
  };
}

export function isSolvable(state: FilmState): boolean {
  return analyzeRoll(state).solvable;
}

/**
 * 找到第一处待接断口，并枚举：
 * 保留全部已核定接缝、且能拼完整卷的所有对接端。
 */
export function firstBreakCandidates(
  state: FilmState,
): { walk: PrefixWalk; candidates: CandidateJoin[] } {
  const { walk, candidates } = analyzeRoll(state);
  return { walk, candidates };
}

function sharedMarksList(
  a: Segment,
  aSide: Side,
  b: Segment,
  bSide: Side,
): string[] {
  const set = markSetAt(b, bSide);
  return marksAt(a, aSide).filter((m) => set.has(m));
}

/** 核定接缝前的静态检查（动态可解性由调用方查询成卷分析结果） */
export type JoinCheck =
  | { ok: true }
  | { ok: false; reason: string };

export function checkJoin(
  state: FilmState,
  a: EndId,
  b: EndId,
): JoinCheck {
  if (a === b) return { ok: false, reason: '不能把一个端与自身相接。' };
  const ea = parseEndId(a);
  const eb = parseEndId(b);
  if (ea.segmentId === eb.segmentId) {
    return { ok: false, reason: '同一胶片的两个端不能自接。' };
  }
  const segById = new Map(state.segments.map((s) => [s.id, s]));
  const sa = segById.get(ea.segmentId);
  const sb = segById.get(eb.segmentId);
  if (!sa || !sb) return { ok: false, reason: '端不属于任何胶片段。' };
  if (!shareMark(sa, ea.side, sb, eb.side)) {
    return {
      ok: false,
      reason: `${a} 与 ${b} 没有共同记号，无法核定。`,
    };
  }
  const busy = state.joins.some((j) => j.a === a || j.b === a || j.a === b || j.b === b);
  if (busy) {
    return { ok: false, reason: '其中至少一个端已经在已核定接缝中。' };
  }
  if (state.reelHead === a || state.reelHead === b) {
    return { ok: false, reason: '卷首端不能参与接缝。' };
  }
  if (state.reelTail === a || state.reelTail === b) {
    return { ok: false, reason: '卷尾端不能参与接缝。' };
  }
  return { ok: true };
}
