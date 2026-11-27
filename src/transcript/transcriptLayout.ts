export interface TranscriptRowSize {
  id: string;
  estimatedHeight: number;
}

export interface TranscriptAnchor {
  id: string;
  index: number;
  offset: number;
}

export interface TranscriptWindow {
  start: number;
  end: number;
}

function rowHeight(value: number) {
  return Number.isFinite(value) ? Math.max(1, value) : 80;
}

/** Pixel offsets for rows with a mix of measured and estimated heights. */
export class TranscriptLayout {
  readonly ids: string[];
  private readonly indexById: Map<string, number>;
  private readonly heights: Float64Array;
  private readonly sums: Float64Array;
  private readonly searchBit: number;

  constructor(rows: readonly TranscriptRowSize[], measured?: ReadonlyMap<string, number>) {
    this.ids = rows.map(({ id }) => id);
    this.indexById = new Map(this.ids.map((id, index) => [id, index]));
    this.heights = Float64Array.from(rows, (row) => rowHeight(measured?.get(row.id) ?? row.estimatedHeight));
    this.sums = new Float64Array(rows.length + 1);
    for (let index = 1; index <= rows.length; index++) {
      this.sums[index] += this.heights[index - 1];
      const parent = index + (index & -index);
      if (parent <= rows.length) this.sums[parent] += this.sums[index];
    }
    this.searchBit = rows.length ? 2 ** Math.floor(Math.log2(rows.length)) : 0;
  }

  index(id: string) {
    return this.indexById.get(id) ?? -1;
  }

  height(index: number) {
    return this.heights[index] ?? 0;
  }

  top(index: number) {
    let sum = 0;
    for (let at = Math.min(this.ids.length, index); at > 0; at -= at & -at) sum += this.sums[at];
    return sum;
  }

  get totalHeight() {
    return this.top(this.ids.length);
  }

  setMeasured(id: string, height: number) {
    const index = this.index(id);
    if (index < 0 || !Number.isFinite(height) || height <= 0) return false;
    const next = rowHeight(height);
    const delta = next - this.heights[index];
    if (Math.abs(delta) < 0.5) return false;
    this.heights[index] = next;
    for (let at = index + 1; at <= this.ids.length; at += at & -at) this.sums[at] += delta;
    return true;
  }

  rowAt(offset: number) {
    const point = Math.max(0, offset);
    let index = 0;
    let accumulated = 0;
    for (let bit = this.searchBit; bit > 0; bit >>= 1) {
      const next = index + bit;
      if (next <= this.ids.length && accumulated + this.sums[next] <= point) {
        accumulated += this.sums[next];
        index = next;
      }
    }
    return this.ids.length ? Math.min(index, this.ids.length - 1) : 0;
  }

  anchor(top: number): TranscriptAnchor | undefined {
    if (!this.ids.length) return undefined;
    const index = this.rowAt(top);
    const offset = index === 0 && top < 0 ? top : Math.max(0, Math.min(this.height(index) - 0.5, top - this.top(index)));
    return { id: this.ids[index], index, offset };
  }

  offset(anchor?: TranscriptAnchor) {
    if (!anchor || !this.ids.length) return 0;
    const found = this.index(anchor.id);
    const index = found < 0 ? Math.max(0, Math.min(this.ids.length - 1, anchor.index)) : found;
    const intraRow = index === 0 && anchor.offset < 0 ? anchor.offset : Math.max(0, Math.min(this.height(index) - 0.5, anchor.offset));
    return this.top(index) + intraRow;
  }

  visible(top: number, viewportHeight: number, overscan: number): TranscriptWindow {
    if (!this.ids.length) return { start: 0, end: 0 };
    return {
      start: this.rowAt(Math.max(0, top - overscan)),
      end: this.rowAt(top + viewportHeight + overscan) + 1,
    };
  }
}
