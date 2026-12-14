// Strategies LuxAlgo Vela confirmed (newest first), kept across loop runs.
import { existsSync, readFileSync } from 'node:fs';
import { P } from './paths';
import type { VelaCriterion } from './vela';

export interface FoundStrategy {
    id: string;
    name: string;
    description: string | null;
    symbol: string;
    timeframe: string;
    criteria: VelaCriterion[];
    url: string;
    foundAt: string;
}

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
