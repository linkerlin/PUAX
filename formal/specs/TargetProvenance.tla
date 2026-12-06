---- MODULE TargetProvenance ----
EXTENDS Naturals, FiniteSets

CONSTANT OutcomeIds
VARIABLES ledger, wins, trustCycles, pressure
vars == <<ledger, wins, trustCycles, pressure>>

Init == ledger = {} /\ wins = 0 /\ trustCycles = 0 /\ pressure = 2

AgentProposal == UNCHANGED vars

SettleTrusted(id) ==
    /\ id \notin ledger
    /\ ledger' = ledger \union {id}
    /\ wins' = wins + 1
    /\ trustCycles' = trustCycles + 1
    /\ UNCHANGED pressure

OperatorReset ==
    pressure' = 0 /\ UNCHANGED <<ledger, wins, trustCycles>>

Next ==
    AgentProposal
    \/ OperatorReset
    \/ \E id \in OutcomeIds : SettleTrusted(id)

Spec == Init /\ [][Next]_vars

TypeInv == ledger \subseteq OutcomeIds /\ wins \in Nat /\ trustCycles \in Nat /\ pressure \in 0..2
AuthorityInv == wins = Cardinality(ledger) /\ trustCycles = Cardinality(ledger)
=============================================================================
