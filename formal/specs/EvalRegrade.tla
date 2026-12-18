---- MODULE EvalRegrade ----
CONSTANTS Fixed
Ids == {"a", "b"}
VARIABLES present, valid, bound, head, publishSucceeded
vars == <<present, valid, bound, head, publishSucceeded>>

TypeOK ==
    /\ present \in [Ids -> BOOLEAN]
    /\ valid \in [Ids -> BOOLEAN]
    /\ bound \in [Ids -> BOOLEAN]
    /\ head \in Ids \cup {"none"}
    /\ publishSucceeded \in BOOLEAN

Init ==
    /\ present = [id \in Ids |-> FALSE]
    /\ valid = [id \in Ids |-> FALSE]
    /\ bound = [id \in Ids |-> FALSE]
    /\ head = "none"
    /\ publishSucceeded = FALSE

WriteCommit(id, isValid, isBound) ==
    /\ ~present[id]
    /\ present' = [present EXCEPT ![id] = TRUE]
    /\ valid' = [valid EXCEPT ![id] = isValid]
    /\ bound' = [bound EXCEPT ![id] = isBound]
    /\ publishSucceeded' = FALSE
    /\ UNCHANGED head

MayPublish(id) ==
    /\ present[id]
    /\ valid[id]
    /\ bound[id]
    /\ IF id = "a" THEN head = "none" ELSE head = "a" /\ present["a"] /\ valid["a"] /\ bound["a"]

Publish(id) ==
    /\ present[id]
    /\ IF Fixed THEN MayPublish(id) ELSE TRUE
    /\ head' = id
    /\ publishSucceeded' = TRUE
    /\ UNCHANGED <<present, valid, bound>>

Corrupt(id) ==
    /\ present[id]
    /\ valid' = [valid EXCEPT ![id] = FALSE]
    /\ publishSucceeded' = FALSE
    /\ UNCHANGED <<present, bound, head>>

Recover(id) ==
    /\ present[id]
    /\ IF Fixed THEN MayPublish(id) ELSE TRUE
    /\ head' = id
    /\ publishSucceeded' = TRUE
    /\ UNCHANGED <<present, valid, bound>>

Next ==
    \/ \E id \in Ids: Publish(id) \/ Corrupt(id) \/ Recover(id)
    \/ \E id \in Ids, isValid, isBound \in BOOLEAN: WriteCommit(id, isValid, isBound)

Spec == Init /\ [][Next]_vars

NoFalsePublishSuccess ==
    publishSucceeded =>
        /\ head \in Ids
        /\ present[head]
        /\ valid[head]
        /\ bound[head]
        /\ IF head = "a" THEN TRUE ELSE present["a"] /\ valid["a"] /\ bound["a"]
=============================================================================
