---- MODULE DreamCapacityAndBorgesGuard ----
EXTENDS Naturals, FiniteSets
CONSTANTS Workers, DreamCap, BorgesCap, L0Quota, AtomicDreamCreate, AtomicBorgesCheck, FixQuotaLoop
VARIABLES activeDreams, dreamPc, wikiPages, wikiPc, l0Bytes, evictableLeft, quotaChecked
vars == <<activeDreams, dreamPc, wikiPages, wikiPc, l0Bytes, evictableLeft, quotaChecked>>

TypeOK ==
  /\ activeDreams \in 0..(DreamCap + Cardinality(Workers))
  /\ dreamPc \in [Workers -> {"idle", "checked_ok", "done"}]
  /\ wikiPages \in 0..(BorgesCap + Cardinality(Workers))
  /\ wikiPc \in [Workers -> {"idle", "checked_ok", "done"}]
  /\ l0Bytes \in 0..6
  /\ evictableLeft \in 0..3
  /\ quotaChecked \in BOOLEAN

Init ==
  /\ activeDreams = 1
  /\ dreamPc = [w \in Workers |-> "idle"]
  /\ wikiPages = 1
  /\ wikiPc = [w \in Workers |-> "idle"]
  /\ l0Bytes = 5
  /\ evictableLeft = 3
  /\ quotaChecked = FALSE

DreamCheck(w) ==
  /\ ~AtomicDreamCreate
  /\ dreamPc[w] = "idle"
  /\ activeDreams < DreamCap
  /\ dreamPc' = [dreamPc EXCEPT ![w] = "checked_ok"]
  /\ UNCHANGED <<activeDreams, wikiPages, wikiPc, l0Bytes, evictableLeft, quotaChecked>>

DreamWriteAfterCheck(w) ==
  /\ ~AtomicDreamCreate
  /\ dreamPc[w] = "checked_ok"
  /\ activeDreams' = activeDreams + 1
  /\ dreamPc' = [dreamPc EXCEPT ![w] = "done"]
  /\ UNCHANGED <<wikiPages, wikiPc, l0Bytes, evictableLeft, quotaChecked>>

DreamCreateAtomic(w) ==
  /\ AtomicDreamCreate
  /\ dreamPc[w] = "idle"
  /\ IF activeDreams < DreamCap
       THEN activeDreams' = activeDreams + 1
       ELSE UNCHANGED activeDreams
  /\ dreamPc' = [dreamPc EXCEPT ![w] = "done"]
  /\ UNCHANGED <<wikiPages, wikiPc, l0Bytes, evictableLeft, quotaChecked>>

WikiCheck(w) ==
  /\ ~AtomicBorgesCheck
  /\ wikiPc[w] = "idle"
  /\ wikiPages < BorgesCap
  /\ wikiPc' = [wikiPc EXCEPT ![w] = "checked_ok"]
  /\ UNCHANGED <<activeDreams, dreamPc, wikiPages, l0Bytes, evictableLeft, quotaChecked>>

WikiWriteAfterCheck(w) ==
  /\ ~AtomicBorgesCheck
  /\ wikiPc[w] = "checked_ok"
  /\ wikiPages' = wikiPages + 1
  /\ wikiPc' = [wikiPc EXCEPT ![w] = "done"]
  /\ UNCHANGED <<activeDreams, dreamPc, l0Bytes, evictableLeft, quotaChecked>>

WikiCreateAtomic(w) ==
  /\ AtomicBorgesCheck
  /\ wikiPc[w] = "idle"
  /\ IF wikiPages < BorgesCap
       THEN wikiPages' = wikiPages + 1
       ELSE UNCHANGED wikiPages
  /\ wikiPc' = [wikiPc EXCEPT ![w] = "done"]
  /\ UNCHANGED <<activeDreams, dreamPc, l0Bytes, evictableLeft, quotaChecked>>

EnforceQuota ==
  /\ ~quotaChecked
  /\ IF FixQuotaLoop
       THEN /\ l0Bytes' = IF l0Bytes - evictableLeft >= 0 THEN l0Bytes - evictableLeft ELSE 0
            /\ evictableLeft' = 0
       ELSE /\ l0Bytes' = IF evictableLeft > 0 /\ l0Bytes > 0 THEN l0Bytes - 1 ELSE l0Bytes
            /\ evictableLeft' = IF evictableLeft > 0 THEN evictableLeft - 1 ELSE 0
  /\ quotaChecked' = TRUE
  /\ UNCHANGED <<activeDreams, dreamPc, wikiPages, wikiPc>>

AllDone ==
  /\ \A w \in Workers : dreamPc[w] = "done" /\ wikiPc[w] = "done"
  /\ quotaChecked = TRUE

TerminalStutter ==
  /\ AllDone
  /\ UNCHANGED vars

Next ==
  \/ (\E w \in Workers :
       DreamCheck(w) \/ DreamWriteAfterCheck(w) \/ DreamCreateAtomic(w)
       \/ WikiCheck(w) \/ WikiWriteAfterCheck(w) \/ WikiCreateAtomic(w))
  \/ EnforceQuota
  \/ TerminalStutter

Spec ==
  Init
    /\ [][Next]_vars
    /\ \A w \in Workers :
         /\ WF_vars(DreamCreateAtomic(w))
         /\ WF_vars(DreamWriteAfterCheck(w))
         /\ WF_vars(WikiCreateAtomic(w))
         /\ WF_vars(WikiWriteAfterCheck(w))
    /\ WF_vars(EnforceQuota)

DreamCapacityRespected == activeDreams <= DreamCap
BorgesCircuitRespected == wikiPages <= BorgesCap
QuotaConvergedWhenEvictable == quotaChecked => (l0Bytes <= L0Quota \/ evictableLeft = 0)
EventuallyAllDone == <> AllDone
=============================================================================
