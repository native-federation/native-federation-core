import type { ImportEdge } from '../../domain/core/providers.contract.js';

// The in-core scanners cannot tell an edge's kind; this goes when providers replace them.
export type ScannedEdge = Omit<ImportEdge, 'kind'>;
