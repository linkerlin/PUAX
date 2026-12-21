---- MODULE DreamRollbackAndReentry ----
EXTENDS FiniteSets
CONSTANTS NoteIds, FixCrossProcessLock, FixRollbackPurge, FixNoCredInherit
VARIABLES phase, lockHeld, daydreamActive, notes, snapshotNotes, credStolen, l3Verified, budgetFailed
vars == <<phase, lockHeld, daydreamActive, notes, snapshotNotes, credStolen, l3Verified, budgetFailed>>

TypeOK ==
  /\ phase \in {"idle", "consolidating", "rolling_back", "done"}
  /\ lockHeld \in BOOLEAN
  /\ daydreamActive \in BOOLEAN
  /\ notes \subseteq NoteIds
  /\ snapshotNotes \subseteq NoteIds
  /\ credStolen \in BOOLEAN
  /\ l3Verified \subseteq NoteIds
  /\ budgetFailed \in BOOLEAN

Init ==
  /\ phase = "idle"
  /\ lockHeld = FALSE
  /\ daydreamActive = FALSE
  /\ notes = {}
  /\ snapshotNotes = {}
  /\ credStolen = FALSE
  /\ l3Verified = {}
  /\ budgetFailed = FALSE

StartConsolidation ==
  /\ phase = "idle"
  /\ daydreamActive = FALSE
  /\ phase' = "consolidating"
  /\ lockHeld' = TRUE
  /\ snapshotNotes' = notes
  /\ budgetFailed' = FALSE
  /\ UNCHANGED <<daydreamActive, notes, credStolen, l3Verified>>

EnterDaydream ==
  /\ daydreamActive = FALSE
  /\ IF FixCrossProcessLock THEN lockHeld = FALSE ELSE TRUE
  /\ daydreamActive' = TRUE
  /\ UNCHANGED <<phase, lockHeld, notes, snapshotNotes, credStolen, l3Verified, budgetFailed>>

ExitDaydream ==
  /\ daydreamActive = TRUE
  /\ daydreamActive' = FALSE
  /\ UNCHANGED <<phase, lockHeld, notes, snapshotNotes, credStolen, l3Verified, budgetFailed>>

CreateMidPassNote(n) ==
  /\ phase = "consolidating"
  /\ n \in NoteIds
  /\ n \notin notes
  /\ notes' = notes \union {n}
  /\ UNCHANGED <<phase, lockHeld, daydreamActive, snapshotNotes, credStolen, l3Verified, budgetFailed>>

CorrectNoteWithNewText(n) ==
  /\ phase = "consolidating"
  /\ n \in NoteIds
  /\ IF FixNoCredInherit
       THEN /\ UNCHANGED <<credStolen, l3Verified>>
       ELSE /\ credStolen' = TRUE
            /\ l3Verified' = l3Verified \union {n}
  /\ UNCHANGED <<phase, lockHeld, daydreamActive, notes, snapshotNotes, budgetFailed>>

CommitSuccess ==
  /\ phase = "consolidating"
  /\ phase' = "done"
  /\ lockHeld' = FALSE
  /\ budgetFailed' = FALSE
  /\ UNCHANGED <<daydreamActive, notes, snapshotNotes, credStolen, l3Verified>>

TriggerBudgetFail ==
  /\ phase = "consolidating"
  /\ phase' = "rolling_back"
  /\ budgetFailed' = TRUE
  /\ UNCHANGED <<lockHeld, daydreamActive, notes, snapshotNotes, credStolen, l3Verified>>

ExecuteRollback ==
  /\ phase = "rolling_back"
  /\ notes' = IF FixRollbackPurge THEN snapshotNotes ELSE notes
  /\ phase' = "done"
  /\ lockHeld' = FALSE
  /\ UNCHANGED <<daydreamActive, snapshotNotes, credStolen, l3Verified, budgetFailed>>

TerminalStutter ==
  /\ phase = "done"
  /\ UNCHANGED vars

Next ==
  \/ StartConsolidation
  \/ EnterDaydream
  \/ ExitDaydream
  \/ \E n \in NoteIds : CreateMidPassNote(n) \/ CorrectNoteWithNewText(n)
  \/ CommitSuccess
  \/ TriggerBudgetFail
  \/ ExecuteRollback
  \/ TerminalStutter

Spec ==
  Init
    /\ [][Next]_vars
    /\ WF_vars(CommitSuccess \/ TriggerBudgetFail)
    /\ WF_vars(ExecuteRollback)

NoOrphanAfterRollback ==
  (phase = "done" /\ budgetFailed) => (notes = snapshotNotes)

NoNestedDream ==
  ~(phase \in {"consolidating", "rolling_back"} /\ daydreamActive)

NoStolenCredentialPromotion ==
  credStolen = FALSE

ConsolidationEventuallyFinishes ==
  (phase = "consolidating") ~> (phase = "done" /\ lockHeld = FALSE)

RollbackEventuallyRestores ==
  (phase = "rolling_back") ~> (phase = "done" /\ notes = snapshotNotes)
=============================================================================
