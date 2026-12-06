import { randomUUID } from 'crypto';

export const CANONICAL_EVENT_SPEC = 'PUAX-CANONICAL/0.1';

export interface CanonicalEvent {
  spec_version: typeof CANONICAL_EVENT_SPEC;
  event_id: string;
  event_type: string;
  session_id: string;
  aggregate_type: 'session';
  aggregate_id: string;
  causation_id?: string;
  correlation_id: string;
  occurred_at: string;
  observed_at: string;
  source: string;
  payload: Record<string, unknown>;
}

export function createCanonicalEvent(input: {
  eventId?: string;
  eventType: string;
  sessionId: string;
  source: string;
  causationId?: string;
  correlationId?: string;
  occurredAt?: string;
  payload?: Record<string, unknown>;
}): CanonicalEvent {
  if (!input.sessionId.trim()) throw new Error('PUAX_EVENT_SESSION_REQUIRED');
  const now = new Date().toISOString();
  const eventId = input.eventId || randomUUID();
  return {
    spec_version: CANONICAL_EVENT_SPEC,
    event_id: eventId,
    event_type: input.eventType,
    session_id: input.sessionId,
    aggregate_type: 'session',
    aggregate_id: input.sessionId,
    causation_id: input.causationId,
    correlation_id: input.correlationId || eventId,
    occurred_at: input.occurredAt || now,
    observed_at: now,
    source: input.source,
    payload: input.payload || {},
  };
}
