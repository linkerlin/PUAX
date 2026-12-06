---- MODULE HostMount ----
VARIABLES backedUp, installed, content, rolledBack
vars == <<backedUp, installed, content, rolledBack>>
Init == backedUp = FALSE /\ installed = FALSE /\ content = "original" /\ rolledBack = FALSE
Backup == ~backedUp /\ backedUp' = TRUE /\ UNCHANGED <<installed, content, rolledBack>>
Install == backedUp /\ installed' = TRUE /\ content' = "puax" /\ rolledBack' = FALSE /\ UNCHANGED backedUp
UserModify == installed /\ content' = "user" /\ UNCHANGED <<backedUp, installed, rolledBack>>
Rollback == installed /\ installed' = FALSE /\ rolledBack' = TRUE /\ content' = (IF content = "user" THEN "user" ELSE "original") /\ UNCHANGED backedUp
Next == Backup \/ Install \/ UserModify \/ Rollback
Spec == Init /\ [][Next]_vars
Inv == rolledBack => ~installed /\ (content = "original" \/ content = "user")
=============================================================================
