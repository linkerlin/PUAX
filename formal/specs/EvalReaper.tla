---- MODULE EvalReaper ----
EXTENDS Naturals

CONSTANTS Fixed
VARIABLES container, expiredOnce, workerUp, reaperUp, hostCrashes
vars == <<container, expiredOnce, workerUp, reaperUp, hostCrashes>>

TypeOK ==
    /\ container \in {"running", "expired", "removed"}
    /\ expiredOnce \in BOOLEAN
    /\ workerUp \in BOOLEAN
    /\ reaperUp \in BOOLEAN
    /\ hostCrashes \in 0..1

Init ==
    /\ container = "running"
    /\ expiredOnce = FALSE
    /\ workerUp = TRUE
    /\ reaperUp = TRUE
    /\ hostCrashes = 0

Expire ==
    /\ container = "running"
    /\ container' = "expired"
    /\ expiredOnce' = TRUE
    /\ UNCHANGED <<workerUp, reaperUp, hostCrashes>>

WorkerCrash ==
    /\ workerUp
    /\ workerUp' = FALSE
    /\ UNCHANGED <<container, expiredOnce, reaperUp, hostCrashes>>

HostCrash ==
    /\ hostCrashes = 0
    /\ hostCrashes' = 1
    /\ workerUp' = FALSE
    /\ reaperUp' = FALSE
    /\ UNCHANGED <<container, expiredOnce>>

RestartReaper ==
    /\ ~reaperUp
    /\ reaperUp' = TRUE
    /\ UNCHANGED <<container, expiredOnce, workerUp, hostCrashes>>

Reap ==
    /\ reaperUp
    /\ container # "removed"
    /\ IF Fixed THEN container = "expired" ELSE TRUE
    /\ container' = "removed"
    /\ UNCHANGED <<expiredOnce, workerUp, reaperUp, hostCrashes>>

Terminal == container = "removed" /\ UNCHANGED vars
Next == Expire \/ WorkerCrash \/ HostCrash \/ RestartReaper \/ Reap \/ Terminal
Spec == Init /\ [][Next]_vars /\ WF_vars(Reap) /\ WF_vars(RestartReaper)

NoEarlyReap == container = "removed" => expiredOnce
EventuallyRemoved == container = "expired" ~> container = "removed"
=============================================================================
