---- MODULE CurrentProvenance ----
EXTENDS Naturals

VARIABLES wins, trustCycles, pressure
vars == <<wins, trustCycles, pressure>>

Init == wins = 0 /\ trustCycles = 0 /\ pressure = 2

EvolveSuccess ==
    wins' = wins + 1 /\ trustCycles' = trustCycles + 1 /\ UNCHANGED pressure

Breakthrough ==
    pressure > 0 /\ pressure' = 0 /\ wins' = wins + 1 /\ trustCycles' = trustCycles + 1

AgentReset ==
    pressure' = 0 /\ UNCHANGED <<wins, trustCycles>>

StopUnknown ==
    wins' = wins + 1 /\ trustCycles' = trustCycles + 1 /\ UNCHANGED pressure

Next == EvolveSuccess \/ Breakthrough \/ AgentReset \/ StopUnknown
Spec == Init /\ [][Next]_vars

NoUntrustedAuthority == wins = 0 /\ trustCycles = 0 /\ pressure = 2
=============================================================================
