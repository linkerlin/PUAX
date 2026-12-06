---- MODULE StoreRecovery ----
EXTENDS Naturals
VARIABLES storeStatus, storedRevision, cacheRevision, overwritten
vars == <<storeStatus, storedRevision, cacheRevision, overwritten>>
Init == storeStatus = "absent" /\ storedRevision = 0 /\ cacheRevision = 0 /\ overwritten = FALSE
Create == storeStatus = "absent" /\ storeStatus' = "valid" /\ storedRevision' = 1 /\ cacheRevision' = 1 /\ UNCHANGED overwritten
ExternalWrite == storeStatus = "valid" /\ storedRevision' = storedRevision + 1 /\ UNCHANGED <<storeStatus, cacheRevision, overwritten>>
RefreshCache == storeStatus = "valid" /\ cacheRevision' = storedRevision /\ UNCHANGED <<storeStatus, storedRevision, overwritten>>
ReadFailure == storeStatus' = "corrupt" /\ UNCHANGED <<storedRevision, cacheRevision, overwritten>>
Recover == storeStatus = "corrupt" /\ storeStatus' = "valid" /\ cacheRevision' = storedRevision /\ UNCHANGED <<storedRevision, overwritten>>
Next == Create \/ ExternalWrite \/ RefreshCache \/ ReadFailure \/ Recover
Spec == Init /\ [][Next]_vars
Inv == storeStatus = "corrupt" => overwritten = FALSE
StateBound == storedRevision < 3
=============================================================================
