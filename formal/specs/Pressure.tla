---- MODULE Pressure ----
EXTENDS Naturals
VARIABLES pressure, peak, wins, trustedSuccesses
vars == <<pressure, peak, wins, trustedSuccesses>>
Init == pressure = 0 /\ peak = 0 /\ wins = 0 /\ trustedSuccesses = 0
Failure == pressure < 4 /\ pressure' = pressure + 1 /\ peak' = (IF peak >= pressure + 1 THEN peak ELSE pressure + 1) /\ UNCHANGED <<wins, trustedSuccesses>>
VerifiedSuccess == pressure' = 0 /\ wins' = wins + 1 /\ trustedSuccesses' = trustedSuccesses + 1 /\ UNCHANGED peak
UserReset == pressure' = 0 /\ UNCHANGED <<peak, wins, trustedSuccesses>>
TimeoutDecay == pressure' = 0 /\ UNCHANGED <<peak, wins, trustedSuccesses>>
Next == Failure \/ VerifiedSuccess \/ UserReset \/ TimeoutDecay
Spec == Init /\ [][Next]_vars
Inv == pressure \in 0..4 /\ peak \in 0..4 /\ peak >= pressure /\ wins = trustedSuccesses
StateBound == wins < 3
=============================================================================
