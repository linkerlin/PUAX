---- MODULE DreamConsolidationBaseline ----
EXTENDS Naturals, FiniteSets
CONSTANTS Notes, MaxL3Lines
VARIABLES status, credActive, l0Refs, l3Index, l3Lines
vars == <<status, credActive, l0Refs, l3Index, l3Lines>>

Init ==
  /\ status = [n \in Notes |-> "none"]
  /\ credActive = [n \in Notes |-> FALSE]
  /\ l0Refs = [n \in Notes |-> FALSE]
  /\ l3Index = {}
  /\ l3Lines = 0

EmitHypothesis(n) ==
  /\ status[n] = "none"
  /\ status' = [status EXCEPT ![n] = "candidate"]
  /\ UNCHANGED <<credActive, l0Refs, l3Index, l3Lines>>

AgentCheck(n) ==
  /\ status[n] = "candidate"
  /\ status' = [status EXCEPT ![n] = "agent_checked"]
  /\ UNCHANGED <<credActive, l0Refs, l3Index, l3Lines>>

\* 缺陷模型：错误地把 agent_checked (agent_supplied) 放行入 L3 顶层索引
LeakyPromote(n) ==
  /\ status[n] = "agent_checked"
  /\ n \notin l3Index
  /\ l3Lines < MaxL3Lines
  /\ l3Index' = l3Index \union {n}
  /\ l3Lines' = l3Lines + 1
  /\ UNCHANGED <<status, credActive, l0Refs>>

Next ==
  \E n \in Notes : EmitHypothesis(n) \/ AgentCheck(n) \/ LeakyPromote(n)

Spec == Init /\ [][Next]_vars

NoUnverifiedPromotion ==
  \A n \in l3Index :
    (status[n] = "verified" /\ credActive[n] = TRUE) \/ status[n] = "failure_trap"
=============================================================================
