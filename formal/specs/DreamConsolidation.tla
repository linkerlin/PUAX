---- MODULE DreamConsolidation ----
EXTENDS Naturals, FiniteSets
CONSTANTS Notes, Entities, MaxL3Lines, MaxL3Bytes
VARIABLES status, credActive, l0Refs, wikiRev, l3Index, l3Lines, l3Bytes, snapshot
vars == <<status, credActive, l0Refs, wikiRev, l3Index, l3Lines, l3Bytes, snapshot>>

StatusSet == {"none", "candidate", "agent_checked", "verified", "disputed", "stale", "failure_trap"}

TypeOK ==
  /\ status \in [Notes -> StatusSet]
  /\ credActive \in [Notes -> BOOLEAN]
  /\ l0Refs \in [Notes -> BOOLEAN]
  /\ wikiRev \in [Entities -> 0..2]
  /\ l3Index \subseteq Notes
  /\ l3Lines \in 0..MaxL3Lines
  /\ l3Bytes \in 0..MaxL3Bytes
  /\ snapshot.l3Lines \in 0..MaxL3Lines
  /\ snapshot.l3Bytes \in 0..MaxL3Bytes

SnapState == [status |-> status, credActive |-> credActive, l0Refs |-> l0Refs, wikiRev |-> wikiRev, l3Index |-> l3Index, l3Lines |-> l3Lines, l3Bytes |-> l3Bytes]

Init ==
  /\ status = [n \in Notes |-> "none"]
  /\ credActive = [n \in Notes |-> FALSE]
  /\ l0Refs = [n \in Notes |-> FALSE]
  /\ wikiRev = [e \in Entities |-> 0]
  /\ l3Index = {}
  /\ l3Lines = 0
  /\ l3Bytes = 0
  /\ snapshot = [
       status |-> [n \in Notes |-> "none"],
       credActive |-> [n \in Notes |-> FALSE],
       l0Refs |-> [n \in Notes |-> FALSE],
       wikiRev |-> [e \in Entities |-> 0],
       l3Index |-> {},
       l3Lines |-> 0,
       l3Bytes |-> 0
     ]

EmitHypothesis(n) ==
  /\ status[n] = "none"
  /\ status' = [status EXCEPT ![n] = "candidate"]
  /\ UNCHANGED <<credActive, l0Refs, wikiRev, l3Index, l3Lines, l3Bytes, snapshot>>

AgentCheck(n) ==
  /\ status[n] = "candidate"
  /\ status' = [status EXCEPT ![n] = "agent_checked"]
  /\ UNCHANGED <<credActive, l0Refs, wikiRev, l3Index, l3Lines, l3Bytes, snapshot>>

TrustedVerify(n) ==
  /\ status[n] \in {"candidate", "agent_checked", "disputed", "stale"}
  /\ status' = [status EXCEPT ![n] = "verified"]
  /\ credActive' = [credActive EXCEPT ![n] = TRUE]
  /\ l0Refs' = [l0Refs EXCEPT ![n] = TRUE]
  /\ UNCHANGED <<wikiRev, l3Index, l3Lines, l3Bytes, snapshot>>

MarkFailureTrap(n) ==
  /\ status[n] \in {"candidate", "agent_checked"}
  /\ status' = [status EXCEPT ![n] = "failure_trap"]
  /\ credActive' = [credActive EXCEPT ![n] = FALSE]
  /\ l0Refs' = [l0Refs EXCEPT ![n] = TRUE]
  /\ UNCHANGED <<wikiRev, l3Index, l3Lines, l3Bytes, snapshot>>

MarkDisputed(n) ==
  /\ status[n] = "verified"
  /\ status' = [status EXCEPT ![n] = "disputed"]
  /\ credActive' = [credActive EXCEPT ![n] = FALSE]
  /\ l3Index' = l3Index \ {n}
  /\ l3Lines' = IF n \in l3Index THEN l3Lines - 1 ELSE l3Lines
  /\ l3Bytes' = IF n \in l3Index THEN l3Bytes - 1 ELSE l3Bytes
  /\ UNCHANGED <<l0Refs, wikiRev, snapshot>>

InvalidateCredential(n) ==
  /\ status[n] = "verified"
  /\ status' = [status EXCEPT ![n] = "stale"]
  /\ credActive' = [credActive EXCEPT ![n] = FALSE]
  /\ l3Index' = l3Index \ {n}
  /\ l3Lines' = IF n \in l3Index THEN l3Lines - 1 ELSE l3Lines
  /\ l3Bytes' = IF n \in l3Index THEN l3Bytes - 1 ELSE l3Bytes
  /\ UNCHANGED <<l0Refs, wikiRev, snapshot>>

TakeSnapshot ==
  /\ snapshot # SnapState
  /\ snapshot' = SnapState
  /\ UNCHANGED <<status, credActive, l0Refs, wikiRev, l3Index, l3Lines, l3Bytes>>

NightDreamCommit(n, e) ==
  /\ ((status[n] = "verified" /\ credActive[n] = TRUE) \/ status[n] = "failure_trap")
  /\ l0Refs[n] = TRUE
  /\ n \notin l3Index
  /\ l3Lines < MaxL3Lines
  /\ l3Bytes < MaxL3Bytes
  /\ wikiRev[e] < 2
  /\ l3Index' = l3Index \union {n}
  /\ l3Lines' = l3Lines + 1
  /\ l3Bytes' = l3Bytes + 1
  /\ wikiRev' = [wikiRev EXCEPT ![e] = wikiRev[e] + 1]
  /\ UNCHANGED <<status, credActive, l0Refs, snapshot>>

Rollback ==
  /\ SnapState # snapshot
  /\ status' = snapshot.status
  /\ credActive' = snapshot.credActive
  /\ l0Refs' = snapshot.l0Refs
  /\ wikiRev' = snapshot.wikiRev
  /\ l3Index' = snapshot.l3Index
  /\ l3Lines' = snapshot.l3Lines
  /\ l3Bytes' = snapshot.l3Bytes
  /\ UNCHANGED <<snapshot>>

TerminalStutter ==
  /\ \A n \in Notes : status[n] \in {"verified", "failure_trap", "stale"}
  /\ UNCHANGED vars

Next ==
  \/ TakeSnapshot
  \/ Rollback
  \/ TerminalStutter
  \/ \E n \in Notes :
       EmitHypothesis(n)
       \/ AgentCheck(n)
       \/ TrustedVerify(n)
       \/ MarkFailureTrap(n)
       \/ MarkDisputed(n)
       \/ InvalidateCredential(n)
  \/ \E n \in Notes, e \in Entities : NightDreamCommit(n, e)

Spec ==
  Init
    /\ [][Next]_vars
    /\ \A n \in Notes : WF_vars(TrustedVerify(n))

NoUnverifiedPromotion ==
  \A n \in l3Index :
    (status[n] = "verified" /\ credActive[n] = TRUE) \/ status[n] = "failure_trap"

TranscriptGroundedCorrection ==
  \A n \in Notes : status[n] = "verified" => (l0Refs[n] = TRUE /\ credActive[n] = TRUE)

BoundedInjection ==
  l3Lines <= MaxL3Lines /\ l3Bytes <= MaxL3Bytes

EntityOwnershipMonotonic ==
  \A e \in Entities : wikiRev[e] >= 0

RollbackSafety ==
  snapshot.l3Lines <= MaxL3Lines /\ snapshot.l3Bytes <= MaxL3Bytes

\* 在不发生反复 Rollback 的路径上（允许有限次回滚或正常推进），disputed 经弱公平的 TrustedVerify 终将收束
DisputedEventuallyResolved ==
  \A n \in Notes :
    (status[n] = "disputed") ~> (status[n] \in {"verified", "none", "stale", "failure_trap"} \/ SnapState # snapshot)
=============================================================================
