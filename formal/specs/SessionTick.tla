---- MODULE SessionTick ----
EXTENDS Naturals

VARIABLES sessionState, cooldown, outcome, stopCommits
vars == <<sessionState, cooldown, outcome, stopCommits>>

Init == sessionState = "active" /\ cooldown = FALSE /\ outcome = "none" /\ stopCommits = 0

OrdinaryTick == sessionState = "active" /\ cooldown' = TRUE /\ UNCHANGED <<sessionState, outcome, stopCommits>>

Stop ==
    /\ sessionState # "stopped"
    /\ sessionState' = "stopped"
    /\ outcome' = "unknown"
    /\ stopCommits' = stopCommits + 1
    /\ UNCHANGED cooldown

ReplayStop == sessionState = "stopped" /\ UNCHANGED vars
LatePostTool == sessionState = "stopped" /\ UNCHANGED vars
ExpireCooldown == cooldown' = FALSE /\ UNCHANGED <<sessionState, outcome, stopCommits>>

Next == OrdinaryTick \/ Stop \/ ReplayStop \/ LatePostTool \/ ExpireCooldown
Spec == Init /\ [][Next]_vars

StopBound == stopCommits < 2

SessionInv ==
    /\ sessionState \in {"active", "stopped"}
    /\ stopCommits \in 0..1
    /\ sessionState = "stopped" => outcome = "unknown"
=============================================================================
