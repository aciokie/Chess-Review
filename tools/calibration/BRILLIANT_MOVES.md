# Brilliant move rules

Brilliant is an explanation of a strong voluntary piece sacrifice with a material
investment that is not repaid by a short capture sequence. It is a move annotation,
separate from the evaluation-based accuracy and rating models.

## Published meaning

[Chess.com's classification documentation](https://support.chess.com/en/articles/8572705-how-are-moves-classified-what-is-a-blunder-or-brilliant-etc)
describes a best or nearly best piece sacrifice, a satisfactory resulting position,
and a position that would not remain completely winning without finding the move.
It also describes greater generosity for newer players, without publishing exact
thresholds. Its [instructional examples](https://www.chess.com/article/view/how-to-play-a-brilliant-move)
include declined sacrifices and distinguish endgame necessity from middlegame
positions with several good choices. These sources guide the meaning; they do not
provide an algorithm to reproduce exactly.

[Zaidi and Guerzhoy's human-annotation research](https://arxiv.org/abs/2406.11895)
also distinguishes perceived brilliance from simply choosing the engine's best
move. Their approach uses human labels, engine strength and game-tree structure.
A material heuristic cannot establish human difficulty or aesthetic merit.

## Implemented policy

`analysis.js` separates board evidence from engine evidence:

1. **Voluntary material offer.** An opponent has a legal capture of a knight,
   bishop, rook or queen. Bounded legal exchange analysis follows captures on
   that square, with branch-specific recaptures, pins, king safety, x-rays and
   promotion gains. Either side can stop the exchange when a legal move outside
   that capture sequence exists. The played move's captured material and promotion
   gain are credited before requiring a strictly positive material cost. Thus an
   equal trade does not qualify, but a rook for a minor and pawn can qualify with
   one pawn net loss. This is an explicit design choice, not a fitted size threshold.
   **Short material refunds do not count as sacrifices**, except for one narrow
   forced-mate case. For each legal acceptance, a separate bounded material search
   considers captures and promotions on every square for three plies after
   acceptance, finishing local exchanges at its horizon. It includes quiet legal
   check evasions inside that horizon and lets either side decline optional captures.
   At least one acceptance must leave a strictly positive net investment after this
   recovery check and the played move's material credit. For example, offering a
   bishop that can be taken by the king does not qualify when the immediate reply
   safely captures a queen elsewhere. Capturing a defended queen is not credited at
   face value: recaptures and countercaptures elsewhere can make that apparent refund
   unprofitable. The exception requires the offerer to be in check, the capture of
   the offered piece to be the only legal reply, and a legal quiet mate immediately
   afterwards. Even then, the separate paired engine score must confirm mate in two;
   board tactics alone never award Brilliant.
2. **An offer attributable to the move.** Moving the offered piece, creating a
   legal offer or increasing its net exchange cost supplies this evidence. For an
   unmoved piece, compare legal exchanges before and after: releasing a pin or
   withdrawing a defender can create an offer without moving that piece. A quiet
   move must not inherit Brilliant merely because unrelated material was already
   hanging. Game history also allows a tempo sacrifice that ignores a newly
   introduced opponent threat. A checking offer can qualify when accepting it is
   a legal check evasion. Repeated checking rook offers remain eligible, including
   defensive sacrifices that draw by stalemate if accepted.
3. **A real choice.** A safe piece can be left in place by another legal move,
   or has a legal move that avoids its local material loss.
   For an attacked piece, a legal alternative must avoid its local material loss,
   by moving it, defending it, removing the attacker or exchanging it fairly.
   A forced sole legal move remains Best. Pure pawn offers do not qualify.
4. **Quality and soundness.** The move must be in the current Excellent
   expected-points-loss bucket, with existing evaluations available. Its resulting
   mover-relative score must be at least -0.5 pawn, or a winning mate. A delayed
   known mate does not qualify. A preceding opponent error is not required.
   Exception (2026-11-22), with no mate on either side: a Good or Inaccuracy move
   that keeps at least +3 pawns and gives up at most 2.5 pawns against the best
   move also qualifies, because engines disagree on how a won position is scored.
5. **Competitive relevance.** Below +6 pawns, without a pre-existing mate score,
   the position passes this gate. Escaping a negative mate score is also eligible.
   At +6 or more, or with a pre-existing winning mate,
   the highest-ranked scored root alternative must fall below +8 and must not
   retain a winning mate. With MultiPV=1, alternative evidence is missing and the
   detector keeps the ordinary category. A high root score alone is not proof that
   the sacrifice was unnecessary: it may be the only winning move.

### Decisive one-line verification

A default one-line review has no runner-up with which to judge a sacrifice in an
already-winning or mating position. When the played move is itself the original
scored top move, the board confirms a voluntary piece offer, and the paired score
meets the decisive-position gates, the review queues only that root for a second
line. This uses the existing idle annotation worker at `annotationDepth()`
(including the fork's SF19 depth-22 floor), yields to the foreground engine, and
stores the completed result as a context-keyed annotation. It does not change the
user's one-line preference, the original best/played score pair, accuracy or
estimated rating.

The verification must agree with the original top move and its winning mate
distance (or confirm the same clearly-winning centipawn result), and supply a
second distinct legal move at the same exact depth. That alternative must fall
below the fork's existing +8-pawn alternative threshold. A forced material refund
is accepted only when the paired played and best scores both show mate in two.
Missing, bounded, stale, incomplete or conflicting verification keeps the ordinary
move label. The same checks apply when a saved review is reopened; no bulk library
reanalysis is scheduled.

Root alternatives must have exact scores at the same reported depth as the top
line, with the expected MultiPV rank and a top PV matching the final best move.
Missing metadata, incomplete iterations and upper/lower bounds do not certify the
already-winning exception. Explicitly bounded root lines also withhold Brilliant.
For provisional annotations, bounded after-position lines withhold it too.
Completed reviews use their exact original-root best/played pair for soundness
and mate transitions; an independent after-position search does not replace that
evidence. The UCI client retains bound metadata and obtains a restricted exact
observation if its final best move differs from the retained exact PV.

An unpaired annotation that uses a matching root line also checks that specific
line's bound, depth, rank and legal move identity against the top line. Unsupported
used evidence leaves the annotation and grade unavailable until it can be checked;
unrelated unused lines do not invalidate independent after-position evidence.
Provisional UCI updates wait for a fresh group of exact, common-depth, distinct
legal MultiPV lines. Every new top line starts a group, including repeated tops
at the same depth. Updates retain the 120 ms throttle; completed engine results
are kept separately and are never replaced with an older coherent preview.

The -0.5/+6 policy thresholds (the upper limit was +5 before 2026-11-21) are conservative, independently chosen annotation
rules. They are not estimates of a published service's hidden thresholds. Root
MultiPV scores use the mover's perspective; stored position evaluations use White's
perspective. Tests cover Black's sign convention explicitly.

The opponent does not need to accept the offer in the played continuation. Engine
evaluation of the resulting position, rather than a later opponent mistake or the
game outcome, supplies the soundness evidence. Board/history evidence is cached per ply;
evaluation-dependent eligibility is recomputed as analysis results arrive.

## Limits and cost

Local offer attribution and avoidability use same-square exchanges with a shared
128-position cap per candidate move. The subsequent cross-square recovery check
has a separate shared 512-position cap, including its horizon exchange work.
Completed results are reused within each budget; incomplete or exhausted results
are never cached. Recovery memo keys also include the remaining horizon. Position
keys retain board, turn, castling and en-passant state; move counters do not affect
this local material calculation. Exhaustion withholds the label.

The recovery check deliberately filters short material-winning combinations,
including some attractive ones. It does not measure human difficulty, search
quiet preparatory moves or non-capturing checks, or establish that compensation
cannot be recovered beyond its horizon. An optional quiet move stops a material
line; the check does not assume that the opponent cooperates with a later fork.
Mate and stalemate have no material bonus in this search, so a sacrifice whose
compensation is mating or drawing remains eligible under the engine gates.
Newly promoted pieces and ambiguous rook relocation are not automatically treated
as offers of existing material. Promotions may still offer a different existing
piece after crediting the promotion gain.

Quiet sacrifices that renew a persistent offer without increasing its local cost
or creating check can be missed. Without preceding history, ignoring a fresh
opponent threat cannot be distinguished from inheriting a persistent offer and
is withheld. The hypothetical opponent turn used for the before-move comparison
clears en-passant rights; it is local board evidence, not a searched counterfactual
continuation.

Existing shallow or unstable evaluations can misjudge soundness. Multiple scored
root alternatives help with already-winning positions, but do not measure human
difficulty or prove that a move is unique. With one line, some genuine only-winning
sacrifices will receive Best/Excellent instead. No additional engine searches are
scheduled automatically by this rule.

## Integration boundary

The current numerical models use public outcomes, observed choices and engine
evidence, as described in [PUBLIC_METHOD.md](PUBLIC_METHOD.md). Brilliant labels
and category counts are excluded from accuracy and rating fitting. Recorded
ratings supply context only in the explicitly named recorded-rating model and
serve as training targets for the separate moves-only rating models.

Annotation changes do not change displayed numerical accuracy or estimated
rating. The current scorer has no category-average accuracy fallback. Regression
tests verify that annotation inputs remain separate from numerical scoring.

Adding a Brilliant bonus to numerical accuracy, adding sacrifice-count predictors,
or fitting rating-dependent annotation weights would change this boundary and
require a new prespecified experiment. They are not part of the current model.

## Verification

The reported bishop offer can be reproduced from this position. The continuation
shows hypothetical acceptance, not the opponent's best defense or a recorded game:

```pgn
[SetUp "1"]
[FEN "r2r2k1/pp4pp/4p3/qP1bNp2/P2Q4/7P/5P2/R3R1K1 b - - 0 1"]

1... Bg2 2. Kxg2 Rxd4 *
```

The bishop offer must not receive Brilliant even with synthetic equal engine
scores that pass all quality gates. An isolated Chrome extension check also
verifies that it renders an ordinary category and grade instead of Brilliant/10.0.

Dedicated legal-board fixtures cover the reported bishop-for-queen countercapture
for both colors and in hypothetical branches, short forcing refunds with quiet
check evasions, unsafe and partial refunds, sound offers without a prior error, losing
offers, exchanges, equal trades, x-rays, pins, unavoidable losses, forced moves,
declined and repeated offers, actual stalemate after acceptance, persistent hanging
material, new threats, defender/pin release, promotions, mate maintenance/delays, missing alternatives,
Black's perspective, progressive evaluation updates and numerical-score isolation.
Classifier scores in these fixtures are synthetic inputs; they are not independent
engine confirmation that each offer is sound.
