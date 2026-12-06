---- MODULE AuthorityComposition ----
EXTENDS Naturals
VARIABLES trustedProofs, arenaReal, authoritativeLessons
vars == <<trustedProofs, arenaReal, authoritativeLessons>>
Init == trustedProofs = 0 /\ arenaReal = 0 /\ authoritativeLessons = 0
AgentEvidence == UNCHANGED vars
TrustedProof == trustedProofs' = trustedProofs + 1 /\ arenaReal' = arenaReal + 1 /\ UNCHANGED authoritativeLessons
AgentLesson == UNCHANGED vars
TrustedLesson == authoritativeLessons' = authoritativeLessons + 1 /\ UNCHANGED <<trustedProofs, arenaReal>>
Next == AgentEvidence \/ TrustedProof \/ AgentLesson \/ TrustedLesson
Spec == Init /\ [][Next]_vars
Inv == arenaReal = trustedProofs
StateBound == trustedProofs < 3 /\ authoritativeLessons < 3
=============================================================================
