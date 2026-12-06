import { createCanonicalEvent } from './canonical-event.js';
import { toAmpEnvelope } from './amp.js';
import type { EvolveResult, TickEvent } from './evolve-cycle.js';
import type { EvidenceSource } from './outcome-settlement.js';
import { stateManager } from './state-manager.js';

export const AMP1_SPEC = 'AMP/1.0-draft';

export function toAmp1Envelope(input: {
  result: EvolveResult;
  sessionId: string;
  event: TickEvent;
  source?: string;
  evidenceSource?: EvidenceSource;
  degraded?: boolean;
}) {
  const legacy = toAmpEnvelope(input.result, input.sessionId, input.event);
  const canonical = createCanonicalEvent({
    eventId: input.result.event_id,
    eventType: input.event,
    sessionId: input.sessionId,
    source: input.source || 'puax_tick',
  });
  return {
    spec: AMP1_SPEC,
    event: {
      id: canonical.event_id,
      type: canonical.event_type,
      causation_id: canonical.causation_id || null,
      correlation_id: canonical.correlation_id,
      source: canonical.source,
    },
    events: legacy.events,
    blocks: legacy.blocks,
    gate: legacy.gate,
    state: {
      ...legacy.state,
      lifecycle: stateManager.getSessionState(input.sessionId).lifecycle,
      revision: stateManager.getSessionState(input.sessionId).revision,
    },
    disposition: input.result.abort || (input.result.happened ? 'applied' : 'silent'),
    evidence: {
      source: input.evidenceSource || (input.result.outcome_proposal ? 'agent_supplied' : 'unknown'),
      outcome: input.result.outcome_proposal?.status || 'not_proposed',
    },
    degradation: {
      status: input.degraded ? 'degraded' : 'none',
      hard_guard_available: null,
    },
  };
}
