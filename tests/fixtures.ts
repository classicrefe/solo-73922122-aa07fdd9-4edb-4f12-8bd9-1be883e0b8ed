import type { FilmState, Segment } from '../src/core/types';
import { endId } from '../src/core/types';
import { makeSegment } from '../src/core/state';

/**
 * 12 段、有多种完整拼法的胶片：
 * S1(卷首) → S2..S11 任意排列、每段正反均可 → S12(卷尾)。
 * 完整拼法共 10! × 2^10 种；第一处待接断口 1-R 的可行对接端有 20 个。
 */
export function multiSolution12(): FilmState {
  const segments: Segment[] = [];
  segments.push(
    makeSegment({ id: 1, marksL: 'HEAD', marksR: 'M', headSide: 'L', mode: 'both' }),
  );
  for (let i = 2; i <= 11; i++) {
    segments.push(
      makeSegment({ id: i, marksL: 'M', marksR: 'M', headSide: 'L', mode: 'both' }),
    );
  }
  segments.push(
    makeSegment({ id: 12, marksL: 'M', marksR: 'TAIL', headSide: 'L', mode: 'both' }),
  );
  return {
    segments,
    reelHead: endId(1, 'L'),
    reelTail: endId(12, 'R'),
    joins: [],
  };
}
