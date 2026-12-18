---- MODULE EvalEvidence ----
EXTENDS Naturals

CONSTANTS Fixed
Runs == {"r1", "r2"}
PlannedTask(r) == IF r = "r1" THEN "task-a" ELSE "task-b"
Phases == {"absent", "staged", "committed", "accepted", "quarantined"}

VARIABLES phase, ownerRun, ownerTask, manifestValid, commitValid, runCompleted
vars == <<phase, ownerRun, ownerTask, manifestValid, commitValid, runCompleted>>

TypeOK ==
    /\ phase \in [Runs -> Phases]
    /\ ownerRun \in [Runs -> Runs \cup {"none"}]
    /\ ownerTask \in [Runs -> {"task-a", "task-b", "none"}]
    /\ manifestValid \in [Runs -> BOOLEAN]
    /\ commitValid \in [Runs -> BOOLEAN]
    /\ runCompleted \in [Runs -> BOOLEAN]

Init ==
    /\ phase = [r \in Runs |-> "absent"]
    /\ ownerRun = [r \in Runs |-> "none"]
    /\ ownerTask = [r \in Runs |-> "none"]
    /\ manifestValid = [r \in Runs |-> FALSE]
    /\ commitValid = [r \in Runs |-> FALSE]
    /\ runCompleted = [r \in Runs |-> FALSE]

Stage(r) ==
    /\ phase[r] = "absent"
    /\ phase' = [phase EXCEPT ![r] = "staged"]
    /\ ownerRun' = [ownerRun EXCEPT ![r] = r]
    /\ ownerTask' = [ownerTask EXCEPT ![r] = PlannedTask(r)]
    /\ manifestValid' = [manifestValid EXCEPT ![r] = TRUE]
    /\ commitValid' = [commitValid EXCEPT ![r] = FALSE]
    /\ UNCHANGED runCompleted

Commit(r) ==
    /\ phase[r] = "staged"
    /\ manifestValid[r]
    /\ phase' = [phase EXCEPT ![r] = "committed"]
    /\ commitValid' = [commitValid EXCEPT ![r] = TRUE]
    /\ UNCHANGED <<ownerRun, ownerTask, manifestValid, runCompleted>>

Accept(r) ==
    /\ phase[r] = "committed"
    /\ commitValid[r]
    /\ IF Fixed
       THEN /\ manifestValid[r]
            /\ ownerRun[r] = r
            /\ ownerTask[r] = PlannedTask(r)
       ELSE TRUE
    /\ phase' = [phase EXCEPT ![r] = "accepted"]
    /\ UNCHANGED <<ownerRun, ownerTask, manifestValid, commitValid, runCompleted>>

CorruptManifest(r) ==
    /\ phase[r] \in {"staged", "committed"}
    /\ manifestValid' = [manifestValid EXCEPT ![r] = FALSE]
    /\ UNCHANGED <<phase, ownerRun, ownerTask, commitValid, runCompleted>>

CopyCommitted(src, dst) ==
    /\ src # dst
    /\ phase[src] = "committed"
    /\ phase[dst] \in {"absent", "quarantined"}
    /\ phase' = [phase EXCEPT ![dst] = "committed"]
    /\ ownerRun' = [ownerRun EXCEPT ![dst] = src]
    /\ ownerTask' = [ownerTask EXCEPT ![dst] = ownerTask[src]]
    /\ manifestValid' = [manifestValid EXCEPT ![dst] = TRUE]
    /\ commitValid' = [commitValid EXCEPT ![dst] = TRUE]
    /\ UNCHANGED runCompleted

RecoverValid(r) ==
    /\ Fixed
    /\ phase[r] = "committed"
    /\ ownerRun[r] = r
    /\ ownerTask[r] = PlannedTask(r)
    /\ ~manifestValid[r]
    /\ manifestValid' = [manifestValid EXCEPT ![r] = TRUE]
    /\ UNCHANGED <<phase, ownerRun, ownerTask, commitValid, runCompleted>>

QuarantineForeign(r) ==
    /\ Fixed
    /\ phase[r] = "committed"
    /\ ownerRun[r] # r
    /\ phase' = [phase EXCEPT ![r] = "quarantined"]
    /\ commitValid' = [commitValid EXCEPT ![r] = FALSE]
    /\ UNCHANGED <<ownerRun, ownerTask, manifestValid, runCompleted>>

CompleteRun(r) ==
    /\ phase[r] = "accepted"
    /\ manifestValid[r]
    /\ commitValid[r]
    /\ ownerRun[r] = r
    /\ ownerTask[r] = PlannedTask(r)
    /\ runCompleted' = [runCompleted EXCEPT ![r] = TRUE]
    /\ UNCHANGED <<phase, ownerRun, ownerTask, manifestValid, commitValid>>

Next ==
    \/ \E r \in Runs: Stage(r) \/ Commit(r) \/ Accept(r) \/ CorruptManifest(r)
        \/ RecoverValid(r) \/ QuarantineForeign(r) \/ CompleteRun(r)
    \/ \E src, dst \in Runs: CopyCommitted(src, dst)

Spec == Init /\ [][Next]_vars

NoUncommittedAccepted ==
    \A r \in Runs: phase[r] = "accepted" => commitValid[r] /\ manifestValid[r]

NoCrossRunAccepted ==
    \A r \in Runs:
        phase[r] = "accepted" => ownerRun[r] = r /\ ownerTask[r] = PlannedTask(r)

NoFalseCompletion ==
    \A r \in Runs:
        runCompleted[r] => /\ phase[r] = "accepted"
                           /\ ownerRun[r] = r
                           /\ ownerTask[r] = PlannedTask(r)
                           /\ manifestValid[r]
                           /\ commitValid[r]
=============================================================================
