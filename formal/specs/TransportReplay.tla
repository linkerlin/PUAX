---- MODULE TransportReplay ----
EXTENDS Naturals, FiniteSets
CONSTANT EventIds
VARIABLES processed, effects
vars == <<processed, effects>>
Init == processed = {} /\ effects = 0
Process(id) == id \notin processed /\ processed' = processed \union {id} /\ effects' = effects + 1
Replay(id) == id \in processed /\ UNCHANGED vars
Next == (\E id \in EventIds : Process(id)) \/ (\E id \in EventIds : Replay(id))
Spec == Init /\ [][Next]_vars
Inv == effects = Cardinality(processed) /\ processed \subseteq EventIds
=============================================================================
