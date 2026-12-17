from ai_local import asr_modes as m


def test_profiles(monkeypatch):
    monkeypatch.setattr(m.companion_settings, "_stored", lambda: {})
    monkeypatch.delenv("AI_LOCAL_ASR_MODE", raising=False)
    monkeypatch.setattr(m, "full_path", lambda: "present")
    assert m.selected()["mode"] == "maximum"
    for name in ("fast", "quality", "maximum"):
        model = m.identity(name)
        assert m.compatible(model)
        model["revision"] = "wrong"
        assert not m.compatible(model)
    assert m.compatible(m.model_identity())
    monkeypatch.setattr(m, "full_path", lambda: None)
    assert m.selected()["mode"] == "fast"


def test_repeats_and_gaps():
    def yes(a, b):
        return dict(text="כן", start_ms=a, end_ms=b)
    words = [yes(14920,15005), yes(14930,15020), yes(15075,15160), yes(16000,16000)]
    rows = m.grouped(words)
    assert [w for r in rows for w in r["words"]] == [words[0], words[2]]
    assert list(m.uncovered(words[:3], [(17000,19000)], 20000)) == [(15160,20000)]
    assert not list(m.uncovered(words[:3], [], 20000))
    overlap = [words[0], dict(words[1], text="כן,"), dict(text="עוד", start_ms=15000, end_ms=15060)]
    row = m.grouped(overlap)[0]
    assert row["text"] == "כן עוד"
    assert row["words"][1]["start_ms"] == 15005
    assert overlap[-1]["start_ms"] == 15000


def test_isolated_direction_controls_are_not_spoken_words():
    word = dict(text="\u202bשלום", start_ms=100, end_ms=450)
    row = m.grouped([dict(text="\u202b", start_ms=0, end_ms=100), word])[0]
    assert row["words"] == [word]
    assert row["start"] == .1
    assert row["text"] == word["text"]
