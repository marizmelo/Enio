"""
Where the wake word's floors sit, measured.

    ~/.enio/vision-venv/bin/python scripts/wake-bench.py            # synthetic voices
    ~/.enio/vision-venv/bin/python scripts/wake-bench.py a.wav b.wav  # your own clips
    ~/.enio/vision-venv/bin/python scripts/wake-bench.py --stop [dir]  # the stop word

With no arguments it has macOS `say` speak the wake phrases, the words
nearest them and some ordinary sentences in every voice it finds from a
fixed list, adds a few clips of noise, and runs each through the detector
that ships (scripts/wake_word.py, the functions the worker calls). It prints
every row, then the wake clip that scored lowest and the other clip that
scored highest: the floor lives between those two, and how far apart they
are is the whole result.

These are synthetic voices. Nobody's own voice, no room, no microphone. A
floor that separates them says the method works and says little about one
person's "Hey Enio" across a kitchen; for that, record 16 kHz mono WAVs and
pass them as arguments. Each is scored and printed, with no verdict on
whether it should have woken: that is the person's to say.

With --stop it measures the other question, the one asked while Enio is
answering: did this utterance begin with "stop"? It says the word and its
neighbours in every voice, then sentences of the kind Enio itself says
(and, given a folder, clips of Enio's own voice saying them, which is what
the microphone hears most while this is asked), and then the word again
with Enio's voice under it at the levels an echo canceller might leave.
What it cannot measure is that canceller: whether a real microphone hears
"stop" over a real speaker is not in any of these clips.

Needs the voice add-on's Python (mlx-whisper). Mac only, for `say`.
"""

import os
import subprocess
import sys
import tempfile
import time
import wave

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import wake_word  # noqa: E402

REPO = os.environ.get("ENIO_VOICE_MODEL", "mlx-community/whisper-small-mlx")

VOICES = [
    "Samantha", "Daniel", "Karen", "Moira", "Tessa", "Rishi", "Fred", "Kathy", "Ralph",
    "Flo (English (US))", "Eddy (English (US))", "Reed (English (US))", "Sandy (English (US))",
    "Shelley (English (UK))", "Grandpa (English (UK))", "Grandma (English (US))",
]

WAKE = [
    "Hey Enio", "Hello Enio", "Enio",
    "Hey Enio, what is the weather tomorrow?",
    "Enio, what time is it?",
    "Hello Enio, add milk to my list",
]

# The words a wake word is mistaken for, then speech that is nothing like it.
OTHER = [
    "Hey", "Hello", "Hey you", "Neo", "Emilio", "India", "Any news?", "Ohio", "Hey Leo",
    "Hello Emily", "And you?", "Video", "Hey Siri", "Okay", "Yeah", "Hi there", "Antonio is here",
    "Hey Julio", "Hello Leo", "Any of you want coffee?", "In your opinion?", "Hey Mario",
    "Henny, oh", "Anyone?", "Hey, new phone?", "Onion", "Genius", "Hello, any update?",
    "I told Enio to do it",
    "Can you pass me the salt, please?",
    "The meeting moved to three, so we have an hour.",
    "No, I think the other one was better.",
]

# The name as a Portuguese speaker says it, written so a Portuguese voice
# says the greeting as English sounds ("Rei" is "Hey" in that mouth).
ACCENT_VOICES = ["Luciana", "Joana", "Eddy (Portuguese (Brazil))", "Flo (Portuguese (Brazil))"]
ACCENT = ["Rei Ênio", "Relôu Ênio", "Ênio", "Ênio, que horas são?"]


# Said to stop it. The last three are the wake phrase, which said over a
# reply means the same.
STOP_SAID = [
    "Stop", "Stop!", "Stop, please", "Stop it", "Okay, stop", "Please stop",
    "Enio, stop", "Hey Enio, stop", "Enio",
]
# Words that sound like it, said alone, and a sentence that opens with it.
# Reported apart: somebody saying one of these over Enio is close enough to
# having told it to stop, and none of them is what a reply sounds like.
STOP_NEAR = ["Top", "Stock", "Stomp", "Step", "Shop", "Start", "Stopped by the store earlier"]
# What Enio's own voice says. Through a speaker and a canceller that lets
# some of it by, these are what the stop question is asked about all day.
REPLIES = [
    "The weather tomorrow is sunny with a high of seventy two.",
    "Sure, I can help with that.",
    "I found three messages from Ana, the newest from this morning.",
    "It is a quarter past four.",
    "Here is what I found.",
    "I added milk to your list.",
    "So the short answer is no, but there is a way around it.",
    "Still working on it.",
    "There are two meetings on your calendar today.",
    "I could not find a file with that name.",
    "Step one is to open the settings.",
    "To stop the server, press control C in the terminal.",
    "Top of the list is the invoice from Tom.",
    "Start by installing the dependencies.",
    "You have no reminders for today.",
    "Good morning! Here is your day.",
]
# How loud Enio's voice still is at the microphone after the canceller, as
# RMS. The recorder calls 0.015 speech: at or over that the utterance never
# ends while Enio talks and the word is not cut out at all.
ECHO_LEVELS = [0.004, 0.008, 0.014]
SAID_LEVEL = 0.05


def installed_voices() -> set[str]:
    out = subprocess.run(["say", "-v", "?"], capture_output=True, text=True).stdout
    names = set()
    for line in out.splitlines():
        # "Eddy (English (US)) en_US    # Hello!": the name is everything
        # before the locale column.
        head = line.split("#")[0].rstrip()
        parts = head.rsplit(None, 1)
        if len(parts) == 2:
            names.add(parts[0].strip())
    return names


def speak(voice: str, text: str, path: str) -> bool:
    done = subprocess.run(
        ["say", "-v", voice, "-o", path, "--data-format=LEI16@16000", text],
        capture_output=True,
    )
    return done.returncode == 0 and os.path.exists(path)


def read(path: str) -> np.ndarray:
    with wave.open(path, "rb") as f:
        frames = f.readframes(f.getnframes())
        channels = f.getnchannels()
    audio = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    return audio


def noises() -> dict[str, np.ndarray]:
    rng = np.random.default_rng(1)
    t = np.arange(16000) / 16000
    out = {}
    for level in (0.02, 0.05, 0.15):
        out[f"white {level}"] = (rng.standard_normal(16000) * level).astype(np.float32)
        walk = np.cumsum(rng.standard_normal(24000)) / 50 * level
        out[f"rumble {level}"] = walk.clip(-1, 1).astype(np.float32)
    out["tone"] = (0.1 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
    out["clap"] = (rng.standard_normal(16000) * np.exp(-t * 30) * 0.5).astype(np.float32)
    clicks = np.zeros(32000)
    for at in range(0, 32000, 2500):
        clicks[at : at + 200] = rng.standard_normal(200) * 0.3
    out["typing"] = clicks.astype(np.float32)
    hum = 0.05 * np.sin(2 * np.pi * 120 * np.arange(48000) / 16000) + rng.standard_normal(48000) * 0.01
    out["hum"] = hum.astype(np.float32)
    return out


def row(kind: str, who: str, text: str, audio: np.ndarray) -> dict:
    started = time.time()
    answer = wake_word.check(audio, REPO)
    took = time.time() - started
    best = wake_word.score(audio, REPO)[0] if audio.size >= wake_word.MIN_SAMPLES else None
    return {
        "kind": kind,
        "who": who,
        "text": text,
        "woke": answer["woke"],
        "phrase": answer["phrase"],
        "rest": answer["rest"],
        # A greeting's candidate can pass where the bare name, which sorts
        # first, does not: a row that woke shows the score that woke it.
        "name": answer["score"] if answer["woke"] else (best["name"] if best else float("-inf")),
        "greeting": best["greeting"] if best else None,
        "best": best["phrase"] if best else "",
        "took": took,
    }


def show(r: dict) -> None:
    mark = {"wake": "+", "accent": "~", "other": "-", "noise": "-", "yours": "?"}[r["kind"]]
    verdict = "WOKE" if r["woke"] else "    "
    greeting = "     " if r["greeting"] is None else f"{r['greeting']:5.1f}"
    rest = f"  rest={r['rest']!r}" if r["rest"] else ""
    print(
        f"{mark} {verdict} name={r['name']:6.2f} greet={greeting} {r['took']:.2f}s  "
        f"{r['who'][:10]:10} {r['text'][:40]!r}{rest}"
    )


def recorder_shaped(audio: np.ndarray) -> np.ndarray:
    """As the recorder cuts it while Enio answers: its pre-roll before the
    word and its short hang after."""
    return np.concatenate([np.zeros(6900, np.float32), audio, np.zeros(7200, np.float32)])


def at_level(audio: np.ndarray, rms: float) -> np.ndarray:
    now = float(np.sqrt(np.mean(np.square(audio)))) or 1.0
    return audio * (rms / now)


def stop_row(kind: str, who: str, text: str, audio: np.ndarray) -> dict:
    started = time.time()
    answer = wake_word.check(audio, REPO, stop=True)
    return {
        "kind": kind,
        "who": who,
        "text": text,
        "stopped": answer["stop"] or answer["woke"],
        "by": "word" if answer["stop"] else ("phrase" if answer["woke"] else ""),
        "stop": answer["stopScore"] if answer["stopScore"] is not None else float("-inf"),
        "name": answer["score"] if answer["score"] is not None else float("-inf"),
        "took": time.time() - started,
    }


def show_stop(r: dict) -> None:
    mark = {"said": "+", "near": "~", "reply": "-", "own": "-", "other": "-", "noise": "-"}.get(r["kind"], "+")
    verdict = "STOP" if r["stopped"] else "    "
    print(
        f"{mark} {verdict} stop={r['stop']:6.2f} name={r['name']:6.2f} {r['took']:.2f}s  "
        f"{r['who'][:10]:10} {r['kind'][:9]:9} {r['text'][:44]!r}"
    )


def stop_bench(own_dir: str | None) -> int:
    have = installed_voices()
    voices = [v for v in VOICES if v in have]
    own = []
    if own_dir:
        for name in sorted(os.listdir(own_dir)):
            if name.endswith(".wav"):
                own.append((name, read(os.path.join(own_dir, name))))

    rows = []

    def add(kind, who, text, audio):
        rows.append(stop_row(kind, who, text, audio))
        show_stop(rows[-1])

    said_clips = []
    # What plays under the word: Enio's own voice when there are clips of
    # it, the first synthetic voice's replies when there are not.
    beds = []
    with tempfile.TemporaryDirectory() as tmp:
        n = 0
        for kind, texts in (("said", STOP_SAID), ("near", STOP_NEAR), ("reply", REPLIES), ("other", OTHER)):
            for voice in voices:
                for text in texts:
                    n += 1
                    path = os.path.join(tmp, f"{n}.wav")
                    if not speak(voice, text, path):
                        continue
                    audio = read(path)
                    add(kind, voice, text, recorder_shaped(audio))
                    if kind == "said" and text in ("Stop", "Okay, stop", "Enio, stop"):
                        said_clips.append((voice, text, audio))
                    if kind == "reply" and voice == voices[0]:
                        beds.append((voice, audio))
    for name, audio in noises().items():
        add("noise", "noise", name, audio)
    # Enio's own voice, whole and as the recorder would cut it mid-sentence
    # (every two seconds, which is no worse than where a real cut falls).
    for name, audio in own:
        add("own", "enio", name, recorder_shaped(audio))
        for at in range(32000, max(32000, audio.size - 16000), 32000):
            add("own", "enio", f"{name} +{at // 16000}s", recorder_shaped(audio[at : at + 48000]))

    # The word with Enio's voice still under it.
    under = own or beds
    echo_rows = {level: [] for level in ECHO_LEVELS}
    if under:
        for level in ECHO_LEVELS:
            for i, (voice, text, audio) in enumerate(said_clips):
                bed = under[i % len(under)][1]
                clip = recorder_shaped(at_level(audio, SAID_LEVEL))
                start = (i * 7919) % max(1, bed.size - clip.size)
                piece = bed[start : start + clip.size]
                if piece.size < clip.size:
                    piece = np.pad(piece, (0, clip.size - piece.size))
                mixed = clip + at_level(piece, level)
                r = stop_row(f"echo{level}", voice, text, mixed.astype(np.float32))
                echo_rows[level].append(r)
                show_stop(r)

    def of(kind):
        return [r for r in rows if r["kind"] == kind]

    said, near, reply, ownr = of("said"), of("near"), of("reply"), of("own")
    other = of("other") + of("noise")
    print(f"\n{len(voices)} voices, model {REPO}, stop floor {wake_word.STOP_FLOOR}, name floor {wake_word.NAME_FLOOR}")
    print(f"told to stop, and it stopped: {sum(r['stopped'] for r in said)} of {len(said)}")
    for text in STOP_SAID:
        mine = [r for r in said if r["text"] == text]
        print(f"    {text!r}: {sum(r['stopped'] for r in mine)} of {len(mine)}")
    print(f"sentences a reply is made of that stopped it: {sum(r['stopped'] for r in reply)} of {len(reply)}")
    if ownr:
        print(f"Enio's own voice that stopped it: {sum(r['stopped'] for r in ownr)} of {len(ownr)}")
    print(f"other speech and noise that stopped it: {sum(r['stopped'] for r in other)} of {len(other)}")
    print(f"words that sound like it, said alone (reported apart): {sum(r['stopped'] for r in near)} of {len(near)}")
    for level in ECHO_LEVELS:
        got = echo_rows[level]
        if got:
            print(f"the word at {SAID_LEVEL} with Enio's voice under it at {level}: {sum(r['stopped'] for r in got)} of {len(got)}")
    if said and (reply or ownr or other):
        words = [r for r in said if not r["text"].startswith(("Enio", "Hey"))]
        low = min(words, key=lambda r: r["stop"])
        high = max(reply + ownr + other, key=lambda r: r["stop"])
        print(f"lowest stop said:      stop={low['stop']:.2f}  {low['who']} {low['text']!r}")
        print(f"highest anything else: stop={high['stop']:.2f}  {high['who']} {high['text']!r}")
    for r in said:
        if not r["stopped"]:
            print("MISSED ", r["who"], repr(r["text"]), f"stop={r['stop']:.2f} name={r['name']:.2f}")
    for r in reply + ownr + other:
        if r["stopped"]:
            print("FALSE  ", r["who"], r["kind"], repr(r["text"]), f"stop={r['stop']:.2f} name={r['name']:.2f}", r["by"])
    everything = rows + [r for got in echo_rows.values() for r in got]
    print(f"mean time per check: {sum(r['took'] for r in everything) / len(everything):.2f}s")
    return 0


def main() -> int:
    wake_word.check(np.full(16000, 0.01, dtype=np.float32) * np.sin(np.arange(16000)), REPO)  # load once

    if len(sys.argv) > 1 and sys.argv[1] == "--stop":
        return stop_bench(sys.argv[2] if len(sys.argv) > 2 else None)

    if len(sys.argv) > 1:
        for path in sys.argv[1:]:
            show(row("yours", os.path.basename(path), path, read(path)))
        print(f"\nname floor {wake_word.NAME_FLOOR}, greeting floor {wake_word.GREETING_FLOOR}")
        return 0

    have = installed_voices()
    voices = [v for v in VOICES if v in have]
    accents = [v for v in ACCENT_VOICES if v in have]
    rows = []
    with tempfile.TemporaryDirectory() as tmp:
        n = 0
        for group, names, texts in (("wake", voices, WAKE), ("other", voices, OTHER), ("accent", accents, ACCENT)):
            for voice in names:
                for text in texts:
                    n += 1
                    path = os.path.join(tmp, f"{n}.wav")
                    if speak(voice, text, path):
                        rows.append(row(group, voice, text, read(path)))
                        show(rows[-1])
    for name, audio in noises().items():
        rows.append(row("noise", "noise", name, audio))
        show(rows[-1])

    wake = [r for r in rows if r["kind"] == "wake"]
    other = [r for r in rows if r["kind"] in ("other", "noise")]
    accent = [r for r in rows if r["kind"] == "accent"]
    missed = [r for r in wake if not r["woke"]]
    false = [r for r in other if r["woke"]]

    print(f"\n{len(voices)} voices, model {REPO}")
    print(f"wake phrases heard: {len(wake) - len(missed)} of {len(wake)}")
    print(f"other speech and noise that woke it: {len(false)} of {len(other)}")
    if accent:
        print(f"Portuguese voices heard: {sum(r['woke'] for r in accent)} of {len(accent)} (reported apart)")

    with_rest = [r for r in wake if "," in r["text"]]
    kept = [r for r in with_rest if r["woke"] and r["rest"]]
    alone = [r for r in wake if "," not in r["text"]]
    invented = [r for r in alone if r["rest"]]
    print(f"a request in the same breath kept: {len(kept)} of {len(with_rest)}")
    print(f"a request invented after a bare wake phrase: {len(invented)} of {len(alone)}")

    if wake and other:
        low = min(wake, key=lambda r: r["name"])
        high = max(other, key=lambda r: r["name"])
        print(f"lowest wake:   name={low['name']:.2f}  {low['who']} {low['text']!r}")
        print(f"highest other: name={high['name']:.2f}  {high['who']} {high['text']!r}")
        print(f"name floor {wake_word.NAME_FLOOR}, greeting floor {wake_word.GREETING_FLOOR}")
    for r in missed:
        print("MISSED ", r["who"], repr(r["text"]), f"name={r['name']:.2f}")
    for r in false:
        print("FALSE  ", r["who"], repr(r["text"]), f"name={r['name']:.2f}", r["phrase"])
    print(f"mean time per check: {sum(r['took'] for r in rows) / len(rows):.2f}s")
    return 0


if __name__ == "__main__":
    sys.exit(main())
