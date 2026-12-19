"""
The wake word: does this utterance begin with "Hey Enio" or "Enio"?

Not answered by reading a transcript. Whisper has never seen the name: left
alone it writes "NEO", "Anio", "Inio" or a loop of one word for it, and told
the name in a prompt it writes "Enio" for "India", "Neo", "And you?" and for
a door slam (measured: one hinted prompt echoed itself for every noise clip
it was given). A transcript is whisper's one best guess, and both of those
are the guess going wrong.

So the question is turned into the one this codebase asks everywhere: a
choice from a closed list. The decoder is not asked what was said. It is
handed each wake phrase and asked how likely those tokens are as the START
of what this audio says, which is one pass of the encoder and a few short
passes of the decoder, with nothing generated. A phrase is heard when the
name's tokens are likely enough given the audio, and, when the phrase has a
greeting, the greeting's are too.

The floors below were set from scripts/wake-bench.py and are only as good as
its clips, which are synthetic voices. Run it, and read the rows nearest the
floor, before changing either number.

What follows the phrase ("Hey Enio, what time is it?") is transcribed with
the phrase forced as the transcript's opening, so the decoder writes only
the rest.
"""

import contextlib
import sys

import numpy as np

# The closed list. A greeting may be followed by a comma, which whisper
# writes or leaves out by ear and which costs a token either way.
NAME = "Enio"
# "Hello" was a third phrase until the owner asked for these two alone
# (18 December 2026). The floors below were set with it on the list.
GREETINGS = ("Hey",)

# Mean log-probability of the name's tokens, given the audio and whatever
# came before them. See scripts/wake-bench.py for where these sit between
# the wake phrases and the words nearest them.
# Set on sixteen synthetic voices: of 522 clips of other speech and noise the
# nearest scored -4.50 (one robotic "Hello, any update?") and the next -5.46,
# while natural voices put the phrases at -1 to -4. A person whose own "Hey
# Enio" lands under it can move it (ENIO_WAKE_FLOOR), and the answer carries
# the score so they can see where theirs lands.
NAME_FLOOR = -5.2
# A phrase with a greeting needs the greeting heard as well: "Enio" scored
# after a "Hey" nobody said is the bare name with a free pass.
GREETING_FLOOR = -3.0

# Asked only while Enio is answering: did the utterance begin with "stop"?
# The same question as the wake phrase, one word of a closed list scored as
# the opening of the audio. It is a word whisper knows, so it scores high
# when said (-0.1 to -2.7 for fifteen voices of sixteen, one at -3.8) and
# ordinary sentences score -9 and under. The floor is held up from below by
# what a reply can sound like: "To stop the server, press..." reached -3.75
# in one voice (scripts/wake-bench.py --stop). What does pass it is a word
# that sounds like it said alone ("Top", "Stomp") and a sentence that opens
# with it ("Stopped by the store"); while Enio is talking, each of those
# stopping it is a fair reading of somebody speaking over it. So is a reply
# of Enio's own that opens with the word, if its voice reaches the
# microphone: that one is the echo canceller's to prevent.
STOP = "stop"
STOP_LEADS = ("Okay", "Please")
STOP_FLOOR = -3.2

# Nothing this short holds the name, and nothing past the first seconds is
# the start of an utterance. Whisper pads to thirty seconds whatever it is
# given, so the cut costs nothing and keeps a monologue from being read.
MIN_SAMPLES = 4000
SCORED_SAMPLES = 16000 * 6


def _model(repo: str):
    import mlx.core as mx
    from mlx_whisper.transcribe import ModelHolder

    # The same holder transcription uses, so the weights are loaded once for
    # both: a second copy would be half a gigabyte for a yes or a no.
    return ModelHolder.get_model(repo, mx.float16)


def _tokenizer(model):
    from mlx_whisper.tokenizer import get_tokenizer

    # English, always: the phrases are English, and the language token is
    # part of what the name's tokens are conditioned on.
    return get_tokenizer(
        model.is_multilingual,
        num_languages=model.num_languages,
        language="en",
        task="transcribe",
    )


def candidates() -> list[dict]:
    """Every way the list can be written: {phrase, greeting, comma}."""
    out = [{"phrase": NAME, "greeting": None, "comma": False}]
    for greeting in GREETINGS:
        for comma in (False, True):
            out.append({"phrase": f"{greeting} {NAME}", "greeting": greeting, "comma": comma})
    return out


def listen(audio: np.ndarray, repo: str):
    """One pass of the encoder, and a function that scores an opening
    against it: (lead tokens, word tokens) -> (lead mean, word mean), mean
    log-probabilities, the lead's None when there is none. Every phrase of
    an utterance is scored against the one pass."""
    import mlx.core as mx
    from mlx_whisper.audio import N_FRAMES, N_SAMPLES, log_mel_spectrogram, pad_or_trim

    model = _model(repo)
    tokenizer = _tokenizer(model)
    sot = list(tokenizer.sot_sequence_including_notimestamps)

    mel = log_mel_spectrogram(audio[:SCORED_SAMPLES], n_mels=model.dims.n_mels, padding=N_SAMPLES)
    mel = pad_or_trim(mel, N_FRAMES, axis=-2).astype(mx.float16)
    features = model.embed_audio(mel[None])

    def opening(lead_text: str | None, comma: bool, word_text: str):
        lead = []
        if lead_text:
            lead = tokenizer.encode(" " + lead_text)
            if comma:
                lead = lead + tokenizer.encode(",")
        word = tokenizer.encode(" " + word_text)
        tokens = lead + word

        logits = model.logits(mx.array([sot + tokens]), features)[0].astype(mx.float32)
        logp = logits - mx.logsumexp(logits, axis=-1, keepdims=True)
        # Row i predicts token i + 1, so the row before each of ours.
        each = [float(logp[len(sot) - 1 + i, t]) for i, t in enumerate(tokens)]
        before = each[: len(lead)]
        after = each[len(lead) :]
        return (sum(before) / len(before) if before else None, sum(after) / len(after))

    return opening


def score(audio: np.ndarray, repo: str, opening=None) -> list[dict]:
    """
    Each candidate with how likely its tokens are as the opening of this
    audio: {phrase, name, greeting}, both mean log-probabilities, greeting
    None for the bare name. Best first.
    """
    opening = opening or listen(audio, repo)
    scored = []
    for cand in candidates():
        greeting, name = opening(cand["greeting"], cand["comma"], NAME)
        scored.append({"phrase": cand["phrase"], "comma": cand["comma"], "name": name, "greeting": greeting})

    scored.sort(key=lambda s: s["name"] + (s["greeting"] or 0.0), reverse=True)
    return scored


def stop_score(audio: np.ndarray, repo: str, opening=None) -> float:
    """How likely "stop" is as the opening of this audio, said alone or
    after one of the leads: the best of them, a lead that was not heard
    counting for nothing."""
    opening = opening or listen(audio, repo)
    # Capital alone, lower case after a lead: how each is written.
    best = opening(None, False, STOP.capitalize())[1]
    for lead in STOP_LEADS:
        for comma in (False, True):
            before, word = opening(lead, comma, STOP)
            if before is not None and before >= GREETING_FLOOR:
                best = max(best, word)
    return best


def heard(scored: list[dict], name_floor: float = NAME_FLOOR, greeting_floor: float = GREETING_FLOOR):
    """The candidate that was said, or None. A greeting that was said wins
    over the bare name, so the rest is not transcribed with "Hey" in it."""
    passing = [
        s
        for s in scored
        if s["name"] >= name_floor and (s["greeting"] is None or s["greeting"] >= greeting_floor)
    ]
    if not passing:
        return None
    with_greeting = [s for s in passing if s["greeting"] is not None]
    pool = with_greeting or passing
    return max(pool, key=lambda s: s["name"] + (s["greeting"] or 0.0))


def _has_words(text: str) -> bool:
    return any(ch.isalnum() for ch in text)


def _plain(text: str) -> str:
    return "".join(ch.lower() for ch in text if ch.isalnum() or ch == " ").strip()


def without_echo(text: str) -> str:
    """
    The rest, with a wake phrase said back taken off its front.

    Forced to open with the phrase and given nothing after it but the
    recorder's second of trailing silence, the decoder writes the phrase
    again: nine bare "Hello Enio" clips of sixteen, when that was a phrase,
    came back with a request that read "Hello Enio". That is not something anybody asked.
    """
    phrases = sorted({_plain(c["phrase"]) for c in candidates()}, key=len, reverse=True)
    changed = True
    while changed:
        changed = False
        plain = _plain(text)
        for phrase in phrases:
            if plain == phrase:
                return ""
            if plain.startswith(phrase + " "):
                # Cut the same number of words off the original, which still
                # has its capitals and punctuation.
                text = " ".join(text.split()[len(phrase.split()) :]).lstrip(",.!?;: ")
                changed = True
                break
    return text


def rest_after(audio: np.ndarray, repo: str, said: dict) -> str:
    """What was asked in the same breath, with the wake phrase left out."""
    import mlx_whisper

    prefix = said["phrase"].replace(" ", ", ", 1) if said["comma"] else said["phrase"]
    with contextlib.redirect_stdout(sys.stderr):
        result = mlx_whisper.transcribe(
            audio,
            path_or_hf_repo=repo,
            verbose=False,
            condition_on_previous_text=False,
            # The phrases are English and were scored as English. Left to
            # detect, a two-word clip is called Japanese or Russian as often
            # as not, and the rest is then written in that.
            language="en",
            prefix=prefix,
            # One pass. The default walks up through five temperatures when
            # a pass looks poor, which is what a clip that is all wake phrase
            # looks like, and took a 0.25 s check to 1.3 s to write nothing.
            temperature=0.0,
        )
    text = (result.get("text") or "").strip().lstrip(",.!?;: ").strip()
    text = without_echo(text)
    # "Enio, stop" with nothing being said to stop is not a request to send
    # on: the model would be asked to answer the word "Stop".
    if _plain(text) == STOP:
        return ""
    return text if _has_words(text) else ""


def check(audio: np.ndarray, repo: str, name_floor: float | None = None, stop: bool = False) -> dict:
    """
    {woke, phrase, score, rest}: the whole answer for one utterance.

    With `stop` the utterance was heard while Enio was answering. The answer
    then also says whether it began with "stop" ({stop, stopScore}), and
    nothing after a wake phrase is read: said over Enio's own voice, a
    transcript of the rest would be Enio's sentences as much as anybody's.
    """
    floor = NAME_FLOOR if name_floor is None else name_floor
    quiet = {"woke": False, "phrase": None, "score": None, "rest": ""}
    if stop:
        quiet = {**quiet, "stop": False, "stopScore": None}
    # The recorder lets a shorter utterance through for the stop word.
    if audio.size < (MIN_SAMPLES // 2 if stop else MIN_SAMPLES):
        return quiet

    # The transcription worker's own gate: whisper finds words in silence.
    rms = float(np.sqrt(np.mean(np.square(audio))))
    peak = float(np.max(np.abs(audio)))
    if rms < 0.005 and peak < 0.05:
        return quiet

    opening = listen(audio, repo)
    scored = score(audio, repo, opening)
    said = heard(scored, name_floor=floor)
    if stop:
        told = stop_score(audio, repo, opening)
        return {
            "woke": said is not None,
            "phrase": said["phrase"] if said else None,
            "score": round(said["name"] if said else scored[0]["name"], 2),
            "rest": "",
            "stop": told >= STOP_FLOOR,
            "stopScore": round(told, 2),
        }

    if said is None:
        # The best score goes back either way: it is how a person finds out
        # that their own "Hey Enio" lands just under the floor.
        return {"woke": False, "phrase": None, "score": round(scored[0]["name"], 2), "rest": ""}

    return {
        "woke": True,
        "phrase": said["phrase"],
        "score": round(said["name"], 2),
        "rest": rest_after(audio, repo, said),
    }
