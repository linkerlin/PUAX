---- MODULE ArenaScope ----
VARIABLES privateA, privateB, publicGlobal, observedB
vars == <<privateA, privateB, publicGlobal, observedB>>
Init == privateA = FALSE /\ privateB = FALSE /\ publicGlobal = FALSE /\ observedB = FALSE
SetPrivateA == privateA' = TRUE /\ UNCHANGED <<privateB, publicGlobal, observedB>>
SetPrivateB == privateB' = TRUE /\ UNCHANGED <<privateA, publicGlobal, observedB>>
SetPublic == publicGlobal' = TRUE /\ UNCHANGED <<privateA, privateB, observedB>>
ReadB == observedB' = publicGlobal /\ UNCHANGED <<privateA, privateB, publicGlobal>>
Next == SetPrivateA \/ SetPrivateB \/ SetPublic \/ ReadB
Spec == Init /\ [][Next]_vars
Inv == observedB => publicGlobal
=============================================================================
