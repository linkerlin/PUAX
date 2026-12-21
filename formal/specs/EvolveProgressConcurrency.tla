---- MODULE EvolveProgressConcurrency ----
EXTENDS Naturals, FiniteSets
CONSTANTS Workers, Sessions, LockedProgressTx
VARIABLES persisted, eventApplied, pc, loaded, pendingSession
vars == <<persisted, eventApplied, pc, loaded, pendingSession>>

TypeOK ==
  /\ persisted \subseteq Sessions
  /\ eventApplied \in 0..Cardinality(Workers)
  /\ pc \in [Workers -> {"idle", "loaded", "done"}]
  /\ loaded \in [Workers -> SUBSET Sessions]
  /\ pendingSession \in [Workers -> Sessions]

Init ==
  /\ persisted = {}
  /\ eventApplied = 0
  /\ pc = [w \in Workers |-> "idle"]
  /\ loaded = [w \in Workers |-> {}]
  /\ pendingSession = [w \in Workers |-> CHOOSE s \in Sessions : TRUE]

LoadUnlocked(w, s) ==
  /\ ~LockedProgressTx
  /\ pc[w] = "idle"
  /\ loaded' = [loaded EXCEPT ![w] = persisted]
  /\ pendingSession' = [pendingSession EXCEPT ![w] = s]
  /\ pc' = [pc EXCEPT ![w] = "loaded"]
  /\ UNCHANGED <<persisted, eventApplied>>

WriteUnlocked(w) ==
  /\ ~LockedProgressTx
  /\ pc[w] = "loaded"
  /\ persisted' = loaded[w] \union {pendingSession[w]}
  /\ eventApplied' = eventApplied + 1
  /\ pc' = [pc EXCEPT ![w] = "done"]
  /\ UNCHANGED <<loaded, pendingSession>>

AtomicCommit(w, s) ==
  /\ LockedProgressTx
  /\ pc[w] = "idle"
  /\ persisted' = persisted \union {s}
  /\ pendingSession' = [pendingSession EXCEPT ![w] = s]
  /\ eventApplied' = IF eventApplied = 0 THEN 1 ELSE eventApplied
  /\ pc' = [pc EXCEPT ![w] = "done"]
  /\ UNCHANGED loaded

AllDone == \A w \in Workers : pc[w] = "done"

TerminalStutter ==
  /\ AllDone
  /\ UNCHANGED vars

Next ==
  \/ (\E w \in Workers, s \in Sessions : LoadUnlocked(w, s) \/ AtomicCommit(w, s))
  \/ (\E w \in Workers : WriteUnlocked(w))
  \/ TerminalStutter

Spec ==
  Init
    /\ [][Next]_vars
    /\ \A w \in Workers :
         /\ WF_vars(WriteUnlocked(w))
         /\ WF_vars(\E s \in Sessions : AtomicCommit(w, s))

NoLostSessionProgress ==
  \A w \in Workers : pc[w] = "done" => pendingSession[w] \in persisted

EventIdempotentOnce ==
  eventApplied <= 1

EventuallyAllDone == <> AllDone
=============================================================================
