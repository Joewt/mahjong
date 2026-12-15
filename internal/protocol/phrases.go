package protocol

// Phrases is the fixed, server-authoritative quick phrase list. No free-text
// chat exists; each player has a cooldown enforced by the room.
var Phrases = []PhraseView{
	{ID: "speed_up", Text: "快点啦", Emoji: "⚡"},
	{ID: "nice", Text: "打得好", Emoji: "👍"},
	{ID: "haha", Text: "哈哈哈", Emoji: "😂"},
	{ID: "sorry", Text: "不好意思", Emoji: "🙏"},
	{ID: "think", Text: "让我想想", Emoji: "🤔"},
	{ID: "lucky", Text: "好运来", Emoji: "🍀"},
}

// PhraseByID looks up a fixed phrase.
func PhraseByID(id string) (PhraseView, bool) {
	for _, p := range Phrases {
		if p.ID == id {
			return p, true
		}
	}
	return PhraseView{}, false
}
