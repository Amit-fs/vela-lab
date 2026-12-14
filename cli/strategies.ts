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
