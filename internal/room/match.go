package room

import (
	"context"
	"errors"
	"log"
	"sort"
	"time"

	"mahjong/internal/bot"
	"mahjong/internal/core"
	"mahjong/internal/game"
	"mahjong/internal/protocol"
	"mahjong/internal/rules"
	"mahjong/internal/store"
)

// HandleMessage routes one post-join client message into the room actor.
func (r *Room) HandleMessage(connID uint64, msg protocol.ClientMessage) {
	r.do(func() { r.s.handleMessage(connID, msg) })
}

func (s *state) seatByConn(connID uint64) int {
	for i := range s.seats {
		st := &s.seats[i]
		if st.kind == occupantHuman && st.conn != nil && st.conn.ID() == connID {
			return i
		}
	}
	return -1
}

func (s *state) handleMessage(connID uint64, msg protocol.ClientMessage) {
	seat := s.seatByConn(connID)
	if seat < 0 {
		return
	}
	switch msg.Type {
	case protocol.ClientAction:
		s.handleActionRequest(seat, msg)
	case protocol.ClientStart:
		s.hostStart(seat, msg.RequestID)
	case protocol.ClientEndMatch:
		s.hostEndMatch(seat, msg.RequestID)
	case protocol.ClientAgain:
		s.hostAgain(seat, msg.RequestID)
	case protocol.ClientAddBot:
		s.hostAddBot(seat, msg)
	case protocol.ClientRemoveBot:
		s.hostRemoveBot(seat, msg)
	case protocol.ClientSetBotLevel:
		s.hostSetBotLevel(seat, msg)
	case protocol.ClientPhrase:
		s.handlePhrase(seat, msg)
	case protocol.ClientLeave:
		// Graceful client-initiated leave keeps the seat and identity for a
		// later reconnect; the server closes the socket afterwards.
		s.disconnect(connID)
	default:
		s.sendError(seat, msg.RequestID, protocol.ErrBadRequest, "未知的消息类型")
	}
}

// checkAndRemember returns true if requestID was already processed for seat
// (within the bounded recent window).
func (s *state) checkAndRemember(seat int, requestID string) bool {
	if requestID == "" {
		return false
	}
	set := s.reqSeen[seat]
	if set == nil {
		set = make(map[string]bool)
		s.reqSeen[seat] = set
	}
	if set[requestID] {
		return true
	}
	set[requestID] = true
	s.reqOrder[seat] = append(s.reqOrder[seat], requestID)
	if len(s.reqOrder[seat]) > 64 {
		oldest := s.reqOrder[seat][0]
		s.reqOrder[seat] = s.reqOrder[seat][1:]
		delete(set, oldest)
	}
	return false
}

func (s *state) requireHost(seat int, requestID string) bool {
	if s.hostSeat != seat || s.seats[seat].kind != occupantHuman || !s.seats[seat].connected {
		s.sendError(seat, requestID, protocol.ErrNotHost, "只有房主可以执行此操作")
		return false
	}
	return true
}

// preflightHost checks host authority and request idempotency. It returns
// true only when the caller should execute the operation.
func (s *state) preflightHost(seat int, requestID string) bool {
	if !s.requireHost(seat, requestID) {
		return false
	}
	if s.checkAndRemember(seat, requestID) {
		s.sendStateAck(seat, requestID)
		return false
	}
	return true
}

func isStaleError(err error) bool {
	return errors.Is(err, game.ErrRoundOver) ||
		errors.Is(err, game.ErrWrongPhase) ||
		errors.Is(err, game.ErrNotYourTurn) ||
		errors.Is(err, game.ErrNotEligible)
}

func gameErrInfo(err error) (string, string) {
	switch {
	case errors.Is(err, game.ErrTileNotInHand):
		return protocol.ErrTileNotInHand, "这张牌不在手牌中"
	case errors.Is(err, game.ErrCannotWin):
		return protocol.ErrCannotWin, "当前不能自摸"
	case errors.Is(err, game.ErrCannotPeng):
		return protocol.ErrCannotPeng, "当前不能碰这张牌"
	case errors.Is(err, game.ErrCannotGang):
		return protocol.ErrCannotGang, "当前不能杠这张牌"
	case errors.Is(err, game.ErrWallEmpty):
		return protocol.ErrWallEmpty, "牌墙已空，不能杠牌"
	case errors.Is(err, game.ErrInvalidAction):
		return protocol.ErrInvalidAction, "无效的操作"
	case errors.Is(err, game.ErrRoundOver), errors.Is(err, game.ErrWrongPhase),
		errors.Is(err, game.ErrNotYourTurn), errors.Is(err, game.ErrNotEligible):
		return protocol.ErrStaleAction, "操作已过期"
	default:
		return protocol.ErrInternal, "操作失败"
	}
}

// ---- player actions ----

func (s *state) handleActionRequest(seat int, msg protocol.ClientMessage) {
	if s.checkAndRemember(seat, msg.RequestID) {
		s.sendStateAck(seat, msg.RequestID)
		return
	}
	if s.phase != protocol.PhasePlaying || s.game == nil || s.game.Phase == game.PhaseEnded {
		// Stale/out-of-phase action: return the current snapshot, never crash.
		s.sendStateAck(seat, msg.RequestID)
		return
	}
	tile := core.Tile(-1)
	if msg.Tile != nil {
		tile = core.Tile(*msg.Tile)
	}
	act := game.Action{Kind: game.ActionKind(msg.Action), Tile: tile}
	if _, err := s.game.Apply(seat, act); err != nil {
		if isStaleError(err) {
			s.sendStateAck(seat, msg.RequestID)
			return
		}
		code, text := gameErrInfo(err)
		s.sendError(seat, msg.RequestID, code, text)
		return
	}
	s.commitAfterApplyLocked()
	s.bump()
	s.broadcastState()
}

// commitAfterApplyLocked updates round-level bookkeeping after a successful
// game action: either the round ended, or a new decision needs timers/bots.
func (s *state) commitAfterApplyLocked() {
	if s.game == nil {
		return
	}
	s.lastEvent = s.game.LastEvent
	if s.game.Phase == game.PhaseEnded {
		s.handleRoundEndLocked()
	} else {
		s.setupDecisionLocked()
	}
}

// ---- host operations ----

func (s *state) hostStart(seat int, requestID string) {
	if !s.preflightHost(seat, requestID) {
		return
	}
	if s.phase != protocol.PhaseLobby {
		s.sendError(seat, requestID, protocol.ErrBadRequest, "当前阶段无法开始牌局")
		return
	}
	// Auto-fill empty seats with normal robots on a copy first; only commit
	// after the match row has been persisted.
	effective := s.seats
	filled := [4]bool{}
	for i := 0; i < 4; i++ {
		if effective[i].kind == occupantEmpty {
			effective[i] = seatState{
				kind:      occupantBot,
				name:      uniqueName(botSeatName(i), &effective, i),
				botLevel:  bot.LevelNormal,
				connected: true,
			}
			filled[i] = true
		}
		if effective[i].kind == occupantBot && !bot.ValidLevel(effective[i].botLevel) {
			effective[i].botLevel = bot.LevelNormal
		}
	}
	start := store.MatchStart{RoomCode: s.r.code, StartedAt: s.now().UTC()}
	for i := 0; i < 4; i++ {
		st := &effective[i]
		start.Players[i] = store.PlayerSeed{
			Seat:      i,
			Name:      st.name,
			IsBot:     st.kind == occupantBot,
			BotLevel:  botLevelString(st),
			TokenHash: st.tokenHash,
		}
	}
	matchID := int64(0)
	if s.r.store != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		id, err := s.r.store.CreateMatch(ctx, start)
		cancel()
		if err != nil {
			log.Printf("room %s: create match failed: %v", s.r.code, err)
			s.sendError(seat, requestID, protocol.ErrInternal, "保存对局失败，请稍后重试")
			return
		}
		matchID = id
	}
	// Commit seats (newly auto-filled robots get agents).
	for i := 0; i < 4; i++ {
		if filled[i] {
			s.seats[i] = effective[i]
		}
		if s.seats[i].kind == occupantBot && s.bots[i] == nil {
			s.bots[i] = s.newBotAgent(s.seats[i].botLevel)
		}
	}
	s.match = &matchState{
		id:        matchID,
		startedAt: start.StartedAt,
		rounds:    []protocol.RoundResultView{},
	}
	s.totals = [4]int{}
	s.settlement = nil
	s.roundResult = nil
	s.lastEvent = nil
	s.roundSeq++
	if err := s.startRoundLocked(1, s.r.rng.Intn(4)); err != nil {
		log.Printf("room %s: start round failed: %v", s.r.code, err)
		s.sendError(seat, requestID, protocol.ErrInternal, "发牌失败")
		return
	}
	s.bump()
	s.broadcastState()
}

func botLevelString(st *seatState) string {
	if st.kind != occupantBot {
		return ""
	}
	return string(st.botLevel)
}

func (s *state) hostEndMatch(seat int, requestID string) {
	if !s.preflightHost(seat, requestID) {
		return
	}
	if s.phase != protocol.PhasePlaying && s.phase != protocol.PhaseRoundEnd {
		s.sendError(seat, requestID, protocol.ErrBadRequest, "当前没有进行中的牌局")
		return
	}
	s.finalizeMatchSettlementLocked(s.seats[seat].name)
}

func (s *state) finalizeMatchSettlementLocked(endedBy string) {
	now := s.now().UTC()
	var carry [4]int
	if s.phase == protocol.PhasePlaying && s.game != nil {
		// The unfinished round is not settled and no round row is written,
		// but kong payments already made in it are kept in the totals.
		carry = s.game.Scores
		for i := 0; i < 4; i++ {
			s.totals[i] += carry[i]
		}
	}
	// Invalidate all pending decision/next-round callbacks.
	s.roundSeq++
	s.decisionSeq++
	s.deadlineAt = 0
	s.decisionTimeout = 0
	s.pendingDealDelay = false

	matchID := int64(0)
	rounds := []protocol.RoundResultView{}
	if s.match != nil {
		matchID = s.match.id
		if len(s.match.rounds) > 0 {
			rounds = append(rounds, s.match.rounds...)
		}
	}
	if s.r.store != nil && matchID > 0 {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		err := s.r.store.EndMatch(ctx, matchID, now, endedBy, s.totals)
		cancel()
		if err != nil {
			log.Printf("room %s: persist match end failed: %v", s.r.code, err)
		}
	}
	s.settlement = s.buildSettlementLocked(matchID, s.timeString(now), endedBy, rounds, carry)
	s.phase = protocol.PhaseSettled
	s.game = nil
	s.roundResult = nil
	s.lastEvent = nil
	s.bump()
	s.broadcastState()
}

func (s *state) hostAgain(seat int, requestID string) {
	if !s.preflightHost(seat, requestID) {
		return
	}
	if s.phase != protocol.PhaseSettled {
		s.sendError(seat, requestID, protocol.ErrBadRequest, "当前无法再来一局")
		return
	}
	s.totals = [4]int{}
	s.roundResult = nil
	s.settlement = nil
	s.match = nil
	s.game = nil
	s.dealer = -1
	s.roundNo = 0
	s.lastEvent = nil
	s.decisionSeq++
	s.roundSeq++
	s.deadlineAt = 0
	s.decisionTimeout = 0
	s.pendingDealDelay = false
	// Human seats, robot seats and their levels are kept; scores are reset.
	s.phase = protocol.PhaseLobby
	s.bump()
	s.broadcastState()
}

func parseSeat(msg protocol.ClientMessage) (int, bool) {
	if msg.Seat == nil {
		return 0, false
	}
	seat := *msg.Seat
	return seat, seat >= 0 && seat < 4
}

func (s *state) hostAddBot(seat int, msg protocol.ClientMessage) {
	reqID := msg.RequestID
	if !s.preflightHost(seat, reqID) {
		return
	}
	if s.phase != protocol.PhaseLobby {
		s.sendError(seat, reqID, protocol.ErrBadRequest, "只能在大厅调整机器人")
		return
	}
	target, ok := parseSeat(msg)
	if !ok {
		s.sendError(seat, reqID, protocol.ErrBadRequest, "无效的座位")
		return
	}
	if s.seats[target].kind != occupantEmpty {
		s.sendError(seat, reqID, protocol.ErrBadRequest, "该座位不是空位")
		return
	}
	level := bot.LevelNormal
	if msg.Level != "" {
		l, err := bot.ParseLevel(msg.Level)
		if err != nil {
			s.sendError(seat, reqID, protocol.ErrBadRequest, "未知的机器人难度")
			return
		}
		level = l
	}
	s.seats[target] = seatState{
		kind:      occupantBot,
		name:      uniqueName(botSeatName(target), &s.seats, target),
		botLevel:  level,
		connected: true,
	}
	s.bots[target] = s.newBotAgent(level)
	s.autoAgents[target] = nil
	s.totals[target] = 0
	s.bump()
	s.broadcastState()
}

func (s *state) hostRemoveBot(seat int, msg protocol.ClientMessage) {
	reqID := msg.RequestID
	if !s.preflightHost(seat, reqID) {
		return
	}
	if s.phase != protocol.PhaseLobby {
		s.sendError(seat, reqID, protocol.ErrBadRequest, "只能在大厅调整机器人")
		return
	}
	target, ok := parseSeat(msg)
	if !ok || s.seats[target].kind != occupantBot {
		s.sendError(seat, reqID, protocol.ErrBadRequest, "该座位没有机器人")
		return
	}
	s.seats[target] = seatState{}
	s.bots[target] = nil
	s.autoAgents[target] = nil
	s.totals[target] = 0
	s.bump()
	s.broadcastState()
}

func (s *state) hostSetBotLevel(seat int, msg protocol.ClientMessage) {
	reqID := msg.RequestID
	if !s.preflightHost(seat, reqID) {
		return
	}
	if s.phase != protocol.PhaseLobby {
		s.sendError(seat, reqID, protocol.ErrBadRequest, "只能在大厅调整机器人")
		return
	}
	target, ok := parseSeat(msg)
	if !ok || s.seats[target].kind != occupantBot {
		s.sendError(seat, reqID, protocol.ErrBadRequest, "该座位没有机器人")
		return
	}
	level, err := bot.ParseLevel(msg.Level)
	if err != nil {
		s.sendError(seat, reqID, protocol.ErrBadRequest, "未知的机器人难度")
		return
	}
	s.seats[target].botLevel = level
	s.bots[target] = s.newBotAgent(level)
	s.autoAgents[target] = nil
	s.bump()
	s.broadcastState()
}

// ---- round lifecycle ----

func (s *state) startRoundLocked(roundNo, dealer int) error {
	wall := core.NewShuffledWall(s.r.rng)
	st, _, err := game.NewRound(wall, dealer, roundNo)
	if err != nil {
		return err
	}
	s.game = st
	s.dealer = dealer
	s.roundNo = roundNo
	s.phase = protocol.PhasePlaying
	s.roundResult = nil
	s.lastEvent = st.LastEvent
	s.pendingDealDelay = true
	s.setupDecisionLocked()
	return nil
}

func (s *state) isBotControlled(seat int) bool {
	if seat < 0 || seat > 3 {
		return false
	}
	st := &s.seats[seat]
	if st.kind == occupantBot {
		return true
	}
	return st.kind == occupantHuman && st.takeover
}

func (s *state) allPendingBotControlled(pending []int) bool {
	if len(pending) == 0 {
		return false
	}
	for _, seat := range pending {
		if !s.isBotControlled(seat) {
			return false
		}
	}
	return true
}

func (s *state) agentFor(seat int) *bot.Agent {
	st := &s.seats[seat]
	if st.kind == occupantBot {
		if s.bots[seat] == nil {
			level := st.botLevel
			if !bot.ValidLevel(level) {
				level = bot.LevelNormal
			}
			s.bots[seat] = s.newBotAgent(level)
		}
		return s.bots[seat]
	}
	if s.autoAgents[seat] == nil {
		s.autoAgents[seat] = s.newBotAgent(bot.LevelNormal)
	}
	return s.autoAgents[seat]
}

// setupDecisionLocked invalidates the previous decision, then starts one
// timeout for the new pending phase and schedules "thinking finished"
// callbacks for bot-controlled seats. All callbacks verify decisionSeq.
func (s *state) setupDecisionLocked() {
	s.decisionSeq++
	seq := s.decisionSeq
	s.deadlineAt = 0
	s.decisionTimeout = 0
	if s.phase != protocol.PhasePlaying || s.game == nil || s.game.Phase == game.PhaseEnded {
		s.pendingDealDelay = false
		return
	}
	pending := s.game.PendingSeats()
	if len(pending) == 0 {
		s.pendingDealDelay = false
		return
	}
	base := s.cfg().TurnTimeout
	if s.game.Phase == game.PhaseResponding {
		base = s.cfg().ResponseTimeout
	}
	lead := time.Duration(0)
	if s.pendingDealDelay {
		lead = s.cfg().DealDelay
	}
	s.pendingDealDelay = false
	botCap := s.cfg().BotTurnTimeout
	allBots := s.allPendingBotControlled(pending)
	total := lead + base
	if allBots && total > botCap {
		total = botCap
	}
	s.deadlineAt = s.now().Add(total).UnixMilli()
	s.decisionTimeout = total.Milliseconds()

	r := s.r
	time.AfterFunc(total, func() {
		r.do(func() { s.onDecisionTimeout(seq) })
	})
	for _, seat := range pending {
		if !s.isBotControlled(seat) {
			continue
		}
		seat := seat
		delay := lead + s.randomBotDelay()
		if delay >= total {
			continue
		}
		time.AfterFunc(delay, func() {
			r.do(func() { s.onBotThink(seat, seq) })
		})
	}
}

func (s *state) botView(seat int) bot.View {
	v := bot.View{
		Seat:    seat,
		Hand:    s.game.Hands[seat],
		Melds:   append([]rules.Meld(nil), s.game.Melds[seat]...),
		Options: s.game.AvailableActions(seat),
	}
	for i := 0; i < 4; i++ {
		v.Discards[i] = append([]core.Tile(nil), s.game.Discards[i]...)
		v.AllMelds[i] = append([]rules.Meld(nil), s.game.Melds[i]...)
	}
	if s.game.LastDiscard != nil {
		v.ClaimTile = s.game.LastDiscard.Tile
		v.HasClaim = true
	}
	return v
}

// fallbackAction returns a legal, simple action for the current options. It
// is used if a bot ever produces an action the engine rejects.
func fallbackAction(hand [core.NumTileKinds]int, opts []game.Option) game.Action {
	for _, o := range opts {
		if o.Kind == game.ActionSelfDraw {
			return game.Action{Kind: game.ActionSelfDraw}
		}
	}
	for _, o := range opts {
		if o.Kind == game.ActionPass {
			return game.Action{Kind: game.ActionPass}
		}
	}
	for _, o := range opts {
		if o.Kind == game.ActionDiscard {
			for t := core.Tile(0); t < core.NumTileKinds; t++ {
				if hand[t] > 0 {
					return game.Action{Kind: game.ActionDiscard, Tile: t}
				}
			}
		}
	}
	if len(opts) > 0 {
		act := game.Action{Kind: opts[0].Kind}
		if opts[0].Tile != nil {
			act.Tile = *opts[0].Tile
		}
		return act
	}
	return game.Action{Kind: game.ActionPass}
}

func (s *state) isPendingSeat(seat int) bool {
	if s.game == nil {
		return false
	}
	for _, p := range s.game.PendingSeats() {
		if p == seat {
			return true
		}
	}
	return false
}

// onBotThink is the "thinking finished" command injected by the room loop
// timer. It is ignored if the decision moved on, the seat is no longer bot
// controlled (e.g. the human reconnected), or it is no longer pending.
func (s *state) onBotThink(seat int, seq uint64) {
	if s.phase != protocol.PhasePlaying || s.game == nil || s.game.Phase == game.PhaseEnded || s.decisionSeq != seq {
		return
	}
	if !s.isBotControlled(seat) || !s.isPendingSeat(seat) {
		return
	}
	ag := s.agentFor(seat)
	s.executeAutomatic(seat, ag)
}

// executeAutomatic lets ag choose for seat, applies it, and broadcasts. On
// any rejected decision it falls back to a legal simple action (normal-bot
// style for timeouts is passed in by the caller).
func (s *state) executeAutomatic(seat int, ag *bot.Agent) {
	if s.game == nil || s.phase != protocol.PhasePlaying {
		return
	}
	view := s.botView(seat)
	act := ag.Decide(view)
	if _, err := s.game.Apply(seat, act); err != nil {
		fb := fallbackAction(view.Hand, view.Options)
		if _, err2 := s.game.Apply(seat, fb); err2 != nil {
			log.Printf("room %s: automatic fallback failed for seat %d: %v / %v", s.r.code, seat, err, err2)
			return
		}
	}
	s.commitAfterApplyLocked()
	s.bump()
	s.broadcastState()
}

// onDecisionTimeout handles the single timeout of the current decision:
// acting -> normal-bot policy (auto self-draw if offered); responding -> pass
// for every still-pending responder.
func (s *state) onDecisionTimeout(seq uint64) {
	if s.phase != protocol.PhasePlaying || s.game == nil || s.game.Phase == game.PhaseEnded || s.decisionSeq != seq {
		return
	}
	if s.game.Phase == game.PhaseResponding {
		pending := append([]int(nil), s.game.PendingSeats()...)
		changed := false
		for _, seat := range pending {
			if !s.isPendingSeat(seat) {
				continue
			}
			if _, err := s.game.Apply(seat, game.Action{Kind: game.ActionPass}); err == nil {
				changed = true
			}
		}
		if changed {
			s.commitAfterApplyLocked()
			s.bump()
			s.broadcastState()
		}
		return
	}
	seat := s.game.Turn
	var ag *bot.Agent
	if s.isBotControlled(seat) {
		ag = s.agentFor(seat)
	} else {
		if s.autoAgents[seat] == nil {
			s.autoAgents[seat] = s.newBotAgent(bot.LevelNormal)
		}
		ag = s.autoAgents[seat]
	}
	s.executeAutomatic(seat, ag)
}

func (s *state) handleRoundEndLocked() {
	s.decisionSeq++
	s.deadlineAt = 0
	s.decisionTimeout = 0
	s.pendingDealDelay = false
	res := s.game.Result
	if res == nil {
		return
	}
	now := s.now().UTC()
	for i := 0; i < 4; i++ {
		s.totals[i] += res.ScoreDeltas[i]
	}
	endedAt := s.timeString(now)
	view := protocol.NewRoundResultView(res, s.totals, endedAt)
	s.roundResult = view
	s.phase = protocol.PhaseRoundEnd
	if s.match != nil {
		s.match.rounds = append(s.match.rounds, *view)
		if s.r.store != nil && s.match.id > 0 {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			err := s.r.store.AddRound(ctx, store.RoundRecord{
				MatchID:     s.match.id,
				RoundNo:     res.RoundNo,
				DealerSeat:  res.DealerSeat,
				WinnerSeat:  res.WinnerSeat,
				HandType:    string(res.HandType),
				BaseScore:   res.Fan,
				ScoreDeltas: res.ScoreDeltas,
				Totals:      s.totals,
				WallLeft:    res.WallLeft,
				EndedAt:     now,
			})
			cancel()
			if err != nil {
				log.Printf("room %s: persist round %d failed: %v", s.r.code, res.RoundNo, err)
			}
		}
	}
	// Automatically start the next round after a short pause. roundSeq
	// invalidates this callback if the host ends the match in the meantime.
	s.roundSeq++
	seq := s.roundSeq
	r := s.r
	time.AfterFunc(s.cfg().ResultDelay, func() {
		r.do(func() {
			if s.phase != protocol.PhaseRoundEnd || s.roundSeq != seq || s.match == nil || s.game == nil {
				return
			}
			s.startNextRoundLocked()
		})
	})
}

func (s *state) startNextRoundLocked() {
	if s.roundResult == nil {
		return
	}
	if s.roundResult.IsDraw {
		s.dealer = s.roundResult.DealerSeat // 荒庄连庄
	} else {
		s.dealer = s.roundResult.WinnerSeat // 胡牌者坐庄
	}
	nextNo := 1
	if s.match != nil {
		nextNo = len(s.match.rounds) + 1
	}
	if err := s.startRoundLocked(nextNo, s.dealer); err != nil {
		log.Printf("room %s: failed to start next round: %v", s.r.code, err)
		return
	}
	s.bump()
	s.broadcastState()
}

// liveTotals returns cumulative match scores including kong payments already
// made in the currently playing round.
func (s *state) liveTotals() [4]int {
	t := s.totals
	if s.phase == protocol.PhasePlaying && s.game != nil {
		for i := 0; i < 4; i++ {
			t[i] += s.game.Scores[i]
		}
	}
	return t
}

func (s *state) buildSettlementLocked(matchID int64, endedAt, endedBy string, rounds []protocol.RoundResultView, carry [4]int) *protocol.SettlementView {
	entries := make([]protocol.RankingEntry, 0, 4)
	for i := 0; i < 4; i++ {
		st := &s.seats[i]
		entries = append(entries, protocol.RankingEntry{
			Seat:     i,
			Name:     st.name,
			IsBot:    st.kind == occupantBot,
			BotLevel: botLevelString(st),
			Score:    s.totals[i],
		})
	}
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].Score != entries[j].Score {
			return entries[i].Score > entries[j].Score
		}
		return entries[i].Seat < entries[j].Seat
	})
	for i := range entries {
		entries[i].Rank = i + 1
	}
	if rounds == nil {
		rounds = []protocol.RoundResultView{}
	}
	return &protocol.SettlementView{
		MatchID:   matchID,
		EndedAt:   endedAt,
		EndedBy:   endedBy,
		Ranking:   entries,
		Rounds:    rounds,
		Carryover: carry,
	}
}
