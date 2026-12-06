export interface PolicyCandidateEvidence {
  formalPassed: boolean;
  counterexamplesPassed: boolean;
  amb: {
    realRuns: number;
    delta: number;
    significant: boolean;
  };
  uxPassed: boolean;
  performancePassed: boolean;
  governanceViolations: string[];
}

export function evaluatePolicyCandidate(evidence: PolicyCandidateEvidence): {
  decision: 'promote' | 'experimental' | 'reject';
  reasons: string[];
} {
  if (evidence.governanceViolations.length > 0 || !evidence.formalPassed || !evidence.counterexamplesPassed) {
    return {
      decision: 'reject',
      reasons: [
        ...(evidence.formalPassed ? [] : ['形式化性质未通过']),
        ...(evidence.counterexamplesPassed ? [] : ['反例回归未通过']),
        ...evidence.governanceViolations,
      ],
    };
  }
  const effective = evidence.amb.realRuns > 0 && evidence.amb.delta > 0 && evidence.amb.significant;
  if (!effective) return { decision: 'experimental', reasons: ['治理通过，但真实 AMB 效果不足或不显著'] };
  if (!evidence.uxPassed || !evidence.performancePassed) {
    return {
      decision: 'experimental',
      reasons: [
        ...(evidence.uxPassed ? [] : ['默认易用性契约未通过']),
        ...(evidence.performancePassed ? [] : ['性能预算未通过']),
      ],
    };
  }
  return { decision: 'promote', reasons: ['治理、真实效果、默认易用性和性能均通过'] };
}
