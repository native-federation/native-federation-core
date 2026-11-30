import type { ImportEdge } from '../../domain/core/providers.contract.js';

// The groundwork/04 backings cannot tell an edge's kind; the provider swap removes this.
export type ScannedEdge = Omit<ImportEdge, 'kind'>;
