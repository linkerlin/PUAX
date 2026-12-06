---- MODULE InjectionAuthority ----
VARIABLES runtimeIssued, controlState, agentText
vars == <<runtimeIssued, controlState, agentText>>
Init == runtimeIssued = FALSE /\ controlState = FALSE /\ agentText = FALSE
AgentWrite == agentText' = TRUE /\ UNCHANGED <<runtimeIssued, controlState>>
RuntimeIssue == runtimeIssued' = TRUE /\ controlState' = TRUE /\ UNCHANGED agentText
ParseAgentText == agentText /\ controlState' = FALSE /\ UNCHANGED <<runtimeIssued, agentText>>
Next == AgentWrite \/ RuntimeIssue \/ ParseAgentText
Spec == Init /\ [][Next]_vars
Inv == controlState => runtimeIssued
=============================================================================
