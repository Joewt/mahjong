import { type Tile, isValidTile } from '../core/tile';

export type MeldKind = 'peng' | 'ming_gang' | 'an_gang' | 'bu_gang';

export interface Meld {
  kind: MeldKind;
  tile: Tile;
  /** Discarder seat for peng / ming_gang, -1 otherwise. */
  from: number;
}

export function isValidMeldKind(s: string): s is MeldKind {
  return s === 'peng' || s === 'ming_gang' || s === 'an_gang' || s === 'bu_gang';
}

export function isKong(m: Meld): boolean {
  return m.kind === 'ming_gang' || m.kind === 'an_gang' || m.kind === 'bu_gang';
}

export function kongPoints(m: Meld): number {
  if (m.kind === 'an_gang') return 2;
  if (m.kind === 'bu_gang') return 1;
  return 0;
}

export function isValidMeld(m: Meld): boolean {
  return isValidTile(m.tile) && isValidMeldKind(m.kind);
}
