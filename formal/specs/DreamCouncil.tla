---- MODULE DreamCouncil ----
EXTENDS FiniteSets
CONSTANT ArtifactRefs
VARIABLES artifacts, consumed, facts
vars == <<artifacts, consumed, facts>>
Init == artifacts = {} /\ consumed = {} /\ facts = {}
Emit(ref) == ref \in ArtifactRefs /\ artifacts' = artifacts \union {ref} /\ UNCHANGED <<consumed, facts>>
Awaken(ref) == ref \in artifacts /\ consumed' = consumed \union {ref} /\ UNCHANGED <<artifacts, facts>>
Vote(ref) == ref \in artifacts /\ UNCHANGED vars
Verify(ref) == ref \in consumed /\ facts' = facts \union {ref} /\ UNCHANGED <<artifacts, consumed>>
Next == (\E ref \in ArtifactRefs : Emit(ref)) \/ (\E ref \in ArtifactRefs : Awaken(ref)) \/ (\E ref \in ArtifactRefs : Vote(ref)) \/ (\E ref \in ArtifactRefs : Verify(ref))
Spec == Init /\ [][Next]_vars
Inv == facts \subseteq consumed /\ consumed \subseteq artifacts
=============================================================================
