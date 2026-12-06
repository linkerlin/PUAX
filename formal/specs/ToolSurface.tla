---- MODULE ToolSurface ----
EXTENDS FiniteSets
CONSTANT ToolNames
VARIABLES extrasA, extrasB
vars == <<extrasA, extrasB>>
Init == extrasA = {} /\ extrasB = {}
RevealA(tool) == tool \in ToolNames /\ extrasA' = extrasA \union {tool} /\ UNCHANGED extrasB
RevealB(tool) == tool \in ToolNames /\ extrasB' = extrasB \union {tool} /\ UNCHANGED extrasA
ResetA == extrasA' = {} /\ UNCHANGED extrasB
Next == (\E tool \in ToolNames : RevealA(tool)) \/ (\E tool \in ToolNames : RevealB(tool)) \/ ResetA
Spec == Init /\ [][Next]_vars
Inv == extrasA \subseteq ToolNames /\ extrasB \subseteq ToolNames
=============================================================================
