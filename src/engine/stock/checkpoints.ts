import type { LatheSnapshot } from "./latheKernel";
import type { MillSnapshot } from "./millKernel";

export type KernelSnapshot =
  | { kind: "mill"; data: MillSnapshot }
  | { kind: "lathe"; data: LatheSnapshot };

export interface Checkpoint {
  segmentIndex: number;
  snapshot: KernelSnapshot;
}

/**
 * Stores periodic stock kernel snapshots for fast O(1..interval) timeline scrubbing.
 */
export class CheckpointStore {
  readonly intervalSegments: number;
  private checkpoints: Checkpoint[] = [];

  constructor(intervalSegments: number) {
    this.intervalSegments = Math.max(1, Math.floor(intervalSegments));
  }

  save(segmentIndex: number, snapshot: KernelSnapshot): void {
    const entry: Checkpoint = { segmentIndex, snapshot };
    const n = this.checkpoints.length;
    if (n === 0 || segmentIndex > this.checkpoints[n - 1].segmentIndex) {
      this.checkpoints.push(entry);
      return;
    }

    // Replace existing entry or insert in sorted ascending order
    let lo = 0;
    let hi = n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const midIdx = this.checkpoints[mid].segmentIndex;
      if (midIdx === segmentIndex) {
        this.checkpoints[mid] = entry;
        return;
      }
      if (midIdx < segmentIndex) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    this.checkpoints.splice(lo, 0, entry);
  }

  findNearestBefore(targetIndex: number): Checkpoint | null {
    const n = this.checkpoints.length;
    if (n === 0) return null;

    let lo = 0;
    let hi = n - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.checkpoints[mid].segmentIndex <= targetIndex) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best >= 0 ? this.checkpoints[best] : null;
  }

  clear(): void {
    this.checkpoints = [];
  }
}
