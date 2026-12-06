import type { EvidenceSource } from './outcome-settlement.js';

export interface CouncilHypothesis {
  id: string;
  kind: 'HYPOTHESIS' | 'INSIGHT';
  content: string;
  status: 'proposed' | 'verified' | 'discarded';
  priority: number;
  evidence_ref?: string;
}

export interface CouncilState {
  hypotheses: Record<string, CouncilHypothesis>;
}

export type CouncilEvent =
  | { type: 'propose'; id: string; kind: 'HYPOTHESIS' | 'INSIGHT'; content: string }
  | { type: 'vote'; id: string; weight: number }
  | { type: 'attest'; id: string; source: EvidenceSource; evidenceRef: string }
  | { type: 'discard'; id: string };

export function initialCouncilState(): CouncilState {
  return { hypotheses: {} };
}

export function reduceCouncil(state: CouncilState, event: CouncilEvent): CouncilState {
  const hypotheses = { ...state.hypotheses };
  if (event.type === 'propose') {
    if (hypotheses[event.id]) throw new Error(`PUAX_COUNCIL_DUPLICATE: ${event.id}`);
    hypotheses[event.id] = { id: event.id, kind: event.kind, content: event.content, status: 'proposed', priority: 0 };
    return { hypotheses };
  }
  const current = hypotheses[event.id];
  if (!current) throw new Error(`PUAX_COUNCIL_NOT_FOUND: ${event.id}`);
  if (event.type === 'discard') {
    hypotheses[event.id] = { ...current, status: 'discarded' };
    return { hypotheses };
  }
  if (event.type === 'vote') {
    hypotheses[event.id] = { ...current, priority: current.priority + event.weight };
    return { hypotheses };
  }
  if (current.kind !== 'HYPOTHESIS' || current.status === 'discarded') return { hypotheses };
  if (event.source !== 'runtime_executed' && event.source !== 'trusted_attestation') return { hypotheses };
  if (!event.evidenceRef.trim()) throw new Error('PUAX_COUNCIL_EVIDENCE_REQUIRED');
  hypotheses[event.id] = { ...current, status: 'verified', evidence_ref: event.evidenceRef };
  return { hypotheses };
}
