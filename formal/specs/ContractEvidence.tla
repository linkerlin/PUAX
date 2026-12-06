---- MODULE ContractEvidence ----
EXTENDS Naturals

VARIABLES contractDigest, presentedDigest, codeDigest, evidenceCodeDigest, evidenceSource, verdict, outcomeSettled
vars == <<contractDigest, presentedDigest, codeDigest, evidenceCodeDigest, evidenceSource, verdict, outcomeSettled>>

Init ==
    contractDigest = "none" /\ presentedDigest = "none" /\ codeDigest = "code-v1"
    /\ evidenceCodeDigest = "none" /\ evidenceSource = "unknown"
    /\ verdict = "pending" /\ outcomeSettled = FALSE

Define ==
    /\ contractDigest = "none"
    /\ contractDigest' = "contract-v1"
    /\ presentedDigest' = "contract-v1"
    /\ UNCHANGED <<codeDigest, evidenceCodeDigest, evidenceSource, verdict, outcomeSettled>>

AgentTamper ==
    /\ contractDigest # "none"
    /\ presentedDigest' = "forged"
    /\ evidenceSource' = "agent_supplied"
    /\ verdict' = "candidate_pass"
    /\ outcomeSettled' = FALSE
    /\ UNCHANGED <<contractDigest, codeDigest, evidenceCodeDigest>>

AgentVerify ==
    /\ contractDigest # "none"
    /\ evidenceSource' = "agent_supplied"
    /\ verdict' = "candidate_pass"
    /\ outcomeSettled' = FALSE
    /\ UNCHANGED <<contractDigest, presentedDigest, codeDigest, evidenceCodeDigest>>

SubmitStoredContract ==
    /\ contractDigest # "none"
    /\ presentedDigest' = contractDigest
    /\ UNCHANGED <<contractDigest, codeDigest, evidenceCodeDigest, evidenceSource, verdict, outcomeSettled>>

TrustedVerify ==
    /\ contractDigest # "none"
    /\ presentedDigest = contractDigest
    /\ evidenceSource' = "runtime_executed"
    /\ evidenceCodeDigest' = codeDigest
    /\ verdict' = "pass"
    /\ outcomeSettled' = TRUE
    /\ UNCHANGED <<contractDigest, presentedDigest, codeDigest>>

CodeChanges ==
    /\ codeDigest' = "code-v2"
    /\ verdict' = "stale"
    /\ outcomeSettled' = FALSE
    /\ UNCHANGED <<contractDigest, presentedDigest, evidenceCodeDigest, evidenceSource>>

Next == Define \/ AgentTamper \/ AgentVerify \/ SubmitStoredContract \/ TrustedVerify \/ CodeChanges
Spec == Init /\ [][Next]_vars

EvidenceInv ==
    outcomeSettled =>
        /\ verdict = "pass"
        /\ evidenceSource \in {"runtime_executed", "trusted_attestation"}
        /\ presentedDigest = contractDigest
        /\ evidenceCodeDigest = codeDigest
=============================================================================
