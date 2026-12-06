---- MODULE TeamTask ----
VARIABLES dependenciesDone, proofValid, completed, disbanded
vars == <<dependenciesDone, proofValid, completed, disbanded>>
Init == dependenciesDone = FALSE /\ proofValid = FALSE /\ completed = FALSE /\ disbanded = FALSE
FinishDependencies == dependenciesDone' = TRUE /\ UNCHANGED <<proofValid, completed, disbanded>>
IssueProof == proofValid' = TRUE /\ UNCHANGED <<dependenciesDone, completed, disbanded>>
Complete == dependenciesDone /\ proofValid /\ ~disbanded /\ completed' = TRUE /\ UNCHANGED <<dependenciesDone, proofValid, disbanded>>
RevokeProof == proofValid' = FALSE /\ completed' = FALSE /\ UNCHANGED <<dependenciesDone, disbanded>>
Disband == disbanded' = TRUE /\ UNCHANGED <<dependenciesDone, proofValid, completed>>
LateWrite == disbanded /\ UNCHANGED vars
Next == FinishDependencies \/ IssueProof \/ Complete \/ RevokeProof \/ Disband \/ LateWrite
Spec == Init /\ [][Next]_vars
Inv == completed => dependenciesDone /\ proofValid
=============================================================================
