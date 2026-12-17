// Strategies LuxAlgo Vela confirmed (newest first), kept across loop runs.
import { existsSync, readFileSync } from 'node:fs';
import { P } from './paths';
import type { VelaCriterion, VelaSides } from './vela';
import type { FilterCheck, Phase2Result } from './filters';
import type { Report, Trade } from './report';

export interface FoundStrategy {
    id: string;
    name: string;
    description: string | null;
    symbol: string;
    timeframe: string;
    criteria: VelaCriterion[];
    url: string;
    foundAt: string;
    /** Vela attempt number the strategy came from. */
    attempts?: number;
    /** Wrapper filter results, per window. */
    filters?: FilterCheck[];
    sides?: VelaSides | null;
    keptSides?: { long: boolean; short: boolean } | null;
    /** Rank score: deflated PF (or OOS PF) discounted by PBO. */
    score?: number;
    family?: string;
    direction?: string;
    /** Vela's robustness report (params, code, exit mix, costs, WF, stress, cross-market, trade list). */
    report?: Omit<Report, 'raw'> | null;
    /** Real annualised return per window (replaces Vela's CAGR). */
    annualised?: Phase2Result['annualised'];
    deflated?: Phase2Result['deflated'];
    overlap?: Phase2Result['overlap'];
    topTrades?: Trade[];
}

/** Strategies ranked best first (score), unscored (pre-0.3.4) after, newest first. */
export const ranked = (list: FoundStrategy[]) => [...list].sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || Date.parse(b.foundAt) - Date.parse(a.foundAt));

export function readStrategies(): FoundStrategy[] {
    try {
        return existsSync(P.strategies) ? JSON.parse(readFileSync(P.strategies, 'utf8')) : [];
    } catch {
        return [];
    }
}

/** Best strategy of a Vela round that did not meet every goal (near-miss), newest first. */
export interface BestTry {
    name: string;
    description: string | null;
    symbol: string;
    timeframe: string;
    idea: string;
    attempts: number;
    meets: [number, number] | null;
    criteria: VelaCriterion[];
    filters?: FilterCheck[];
    url: string;
    at: string;
}

export function readTries(): BestTry[] {
    try {
        return existsSync(P.tries) ? JSON.parse(readFileSync(P.tries, 'utf8')) : [];
    } catch {
        return [];
    }
}
