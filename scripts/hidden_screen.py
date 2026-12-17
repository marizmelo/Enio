#!/usr/bin/env python3
"""
A screen of Enio's own: a display no monitor shows, held while the agent
runs with the hidden screen on, with the windows of the apps a plan opened
kept on it.

The owner asked (15 December 2026) for Enio to do its work somewhere other
than their screens, with a way to bring that work to them. One login has
one keyboard focus, so this cannot give Enio a keyboard of its own: a step
that presses keys still takes the person's for its moment. When a step
leaves the keyboard with an app kept here, it is given back to the app
the person was in, after that step, or after the last step that needs it
(`hold`): a later step that types relies on the app an earlier one
brought forward, and given back in between, its keys would land in the
person's app. What this does give is a place for windows. An app a plan
opens shows up here and not over the person's work.

The display is CGVirtualDisplay, a private CoreGraphics class (DeskPad and
BetterDisplay are built on it). Every class and selector is looked up
before it is used, so a macOS without them is a sentence, never a crash,
and the agent then works on the person's screen as it always did.

It lives exactly as long as this process holds it. Closing stdin, SIGTERM
or SIGINT releases it, and macOS moves whatever was on it to the main
display, which is "bring everything back" for free. A process that dies
leaves nothing behind either, with one wrinkle measured on macOS 26.6:
while the displays are asleep or the screen is locked, macOS does not
retire a released display until the displays wake. Nothing is drawn on it
meanwhile, and waking is what removes it.

macOS puts a new display beside the main one, so the pointer could wander
onto it and be lost. Moving the display to a corner through a display
configuration took ten seconds a try with the screen locked, and macOS
answers such a change by pinning a virtual display until its process ends;
so the display stays where macOS put it and the pointer is put back at the
edge it crossed, the way an edge with nothing past it stops it.

While the screen is locked, macOS refuses to move any window. That is tried
again on the next look, so a run started from a phone does its work and its
windows are tidied once somebody unlocks.

Protocol: one JSON object per line. The agent sends commands with an id
and gets one reply with that id; this process also sends events, unasked.
A run carries an id of its own, given by the agent, on its every command:
two plans can run at once, and a start whose answer came too late is ended
by the agent all the same, so a run never stays open here for good.

    {"id": 1, "cmd": "state"}
    {"id": 2, "cmd": "run-start", "run": 7, "names": ["TextEdit"], "asked": []}
    {"id": 3, "cmd": "step-start", "run": 7, "opens": ["TextEdit"]}
    {"id": 4, "cmd": "step-end", "run": 7, "hold": false}
    {"id": 5, "cmd": "run-end", "run": 7}
    {"id": 6, "cmd": "bring", "app": "TextEdit", "forward": true}   (app null: all)

    {"event": "ready", "display": 52, "bounds": [x, y, w, h]}
    {"event": "apps", "apps": [{"pid": 1, "name": "Code", "windows": 1, "full": "Visual Studio Code"}], "bounds": [x, y, w, h]}
    {"event": "failed", "error": "...", "lasting": true}   (lasting: fails the same way every time)
    {"event": "gone"}

Which apps are kept is decided with the agent: an app a run names, that
was not running when the run began, that the person did not ask to see,
and that started while the run went on. It stays kept until it quits or
comes to the person, whatever kind of app it is while a run goes on: one
that gives up its Dock icon when its window closes still has the window
put here when a step opens it again. With no run left, one that has
neither a Dock icon nor a window is let go: it lives in the menu bar now,
and what it shows from there is the person's. It is let go on its own
answer that it has no window, an empty list or an error that means none,
one minimized or full screen counted, never on a question it was too busy
to answer. An app the person had open is theirs and is never moved here,
whatever kind of app it was (a menu-bar app that opens a window is still
theirs) and however a plan restarts it: quit and opened again, it is a
new process under their app's name, and still theirs. One a run asks to
see, that an earlier run kept, is brought back to them as the run starts,
and its launch is waited for as the run's own are, so a run going on
beside it cannot take it as it starts. A window of anybody else's that
turns up here (an app restoring a window to where it last was) is moved
to the person's screen, one full screen taken out of full screen first.

An app kept here that comes forward while no step is in hand is brought
to the person's screen. Either they brought it forward (its Dock icon,
Command-Tab), or a script this process was not told of did (a plan run
from the terminal's chat or by `enio daemon`, a script of their own), and
either way what is typed next goes to it, so it has to be where it can be
seen. Not while a step runs or holds the keyboard: then the keyboard is
the plan's, and it is given back when the step ends. And not while its
own launch is finishing: an app comes forward by itself when its first
window shows, which for a slow one is long after the step that opened it
ended, and again when its main window follows a splash, so until a few
seconds after the last window it showed while starting (`settling`), and
in the moments after any step, the keyboard goes back to the person's app
instead. Its windows are told apart, not counted: a main window that
takes the splash's place between two looks is as new as one beside it,
and one minimized and shown again is the window it was. A look it was too
busy to answer sees no window come or go. A window more that shows while
a step is in flight in a run that names the app (File > New) is the
step's doing, and starts nothing. A step of a run that does not name it,
one of two plans at once, tells other apps. The cost is a window the
person opens while it is starting (New Window, from its Dock icon): taken
for its launch too, it has their click give the keyboard back rather than
bring the app, for at most twenty-five seconds after it was kept
(LAUNCHING and SETTLE).

An app brought to the person because it came forward has its minimized
windows left to macOS, which does here what it does on their screen: with
every window minimized, a click on its Dock icon brings one back, a
window's thumbnail brings back that window, and Command-Tab none. The
window comes back where it was, here, and the app being theirs by then,
the look for strays moves it to their screen. Asking back the first one as
well brought a window nobody clicked, made main over the one they did: a
window on its way back from the Dock reads as minimized for a moment after
its app is in front. Enio's own Bring brings the first minimized window of
an app that has nothing else to show, which would otherwise take the
keyboard with nothing to type into; pressed within a moment of a click in
the Dock, it can bring that window beside the one clicked (`bring`).

Moving windows takes the Accessibility grant, and without it every move
fails with nothing said, so a process without it makes no screen and says
why.
"""

import json
import os
import queue
import re
import signal
import sys
import threading
import time
import unicodedata

try:
    import objc
    import Quartz
    import ApplicationServices as AS
    from AppKit import NSWorkspace
    from Foundation import NSDate, NSRunLoop
except ImportError:  # pragma: no cover - the agent checks the interpreter first
    print(json.dumps({"event": "failed", "error": "pyobjc is not installed"}), flush=True)
    sys.exit(1)

NAME = "Enio hidden screen"
# Arbitrary: no real vendor owns them. macOS keys what it remembers about a
# display (its arrangement, its mode, a colour profile written once under
# /Library/ColorSync/Profiles/Displays) by vendor, product and serial, so one
# identity is reused: three serials at most, the next tried only while the
# one before is still being retired.
VENDOR, PRODUCT = 0x454E, 0x494F
SERIALS = (1, 2, 3)
WIDTH, HEIGHT = 1920, 1200
REGULAR = 0  # NSApplicationActivationPolicyRegular

# What a Mac without the classes, or with them changed, says. They fail the
# same way every time, so the agent offers no Try again for them (`lasting`).
NO_WAY = "macOS on this computer has no way to make a hidden screen"
CHANGED = "macOS on this computer has changed how a hidden screen is made"


def failure(why):
    """What the agent is told when the screen cannot be made. `lasting`
    when it will fail the same way at every try: the agent then offers no
    Try again, and says why where the switch is."""
    return {"event": "failed", "error": why, **({"lasting": True} if why in (NO_WAY, CHANGED) else {})}

LOOK_EVERY = 0.25
STRAYS_EVERY = 1.0
# How long a step's open is waited for: `open -g` returns before the app
# has started, and the next step should find its window here already.
LAUNCH_WAIT = 4.0
WINDOW_WAIT = 2.0
# After a step, an app still finishing its launch can come forward late.
GRACE = 2.0
# An app kept here comes forward by itself when its first window shows,
# which can be long after the step that opened it ended (an Electron app's
# first window, seconds after its process), and again when its main window
# follows a splash. Its launch is finishing until SETTLE after a window it
# had not shown at the last look, its first or one more, shown while it was
# kept less than LAUNCHING ago (one more: while no step of a run that names
# it was in flight); with no window yet, for LAUNCHING after it was kept. So
# a window of the person's own in that time holds it back from them for
# LAUNCHING + SETTLE at most.
# An app that comes forward once its launch has finished is somebody's
# doing, with a window more or not, and with its first window too: kept
# LAUNCHING ago with none, it is not starting any more, and a window it
# shows as it comes forward is the person's click on its Dock icon, or a
# launch too slow to tell from one.
SETTLE = 5.0
LAUNCHING = 20.0
# What an app can answer, besides an empty list, when it has no window:
# kAXErrorNoValue, kAXErrorAttributeUnsupported, kAXErrorNotImplemented.
NO_WINDOW = (-25212, -25205, -25208)
# How long a window minimized or full screen is waited for to be an ordinary
# window again before it is moved to the person's screen: for every window of
# one Bring together, so a Bring of many that do not come back waits it once.
SHOW_WAIT = 1.5


def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def spin(seconds):
    """Let the run loop turn: NSWorkspace learns of apps starting, quitting
    and coming forward only through it, and a process that never turns it
    sees the list it was born with."""
    NSRunLoop.currentRunLoop().runUntilDate_(NSDate.dateWithTimeIntervalSinceNow_(seconds))


def attr(element, key):
    err, value = AS.AXUIElementCopyAttributeValue(element, key, None)
    return value if err == 0 else None


def rect_of(display):
    b = Quartz.CGDisplayBounds(display)
    return (b.origin.x, b.origin.y, b.size.width, b.size.height)


def online():
    err, ids, count = Quartz.CGGetOnlineDisplayList(32, None, None)
    return [int(i) for i in ids[:count]] if err == 0 else []


def nearest(point, rects):
    """The closest point to `point` on any of `rects`, one point in from
    their edges."""
    best, gap = None, None
    for x, y, w, h in rects:
        cx = min(max(point[0], x + 1), x + w - 2)
        cy = min(max(point[1], y + 1), y + h - 2)
        d = (cx - point[0]) ** 2 + (cy - point[1]) ** 2
        if gap is None or d < gap:
            best, gap = (cx, cy), d
    return best


def locked():
    session = Quartz.CGSessionCopyCurrentDictionary()
    return bool(session and session.get("CGSSessionScreenIsLocked"))


def squeezed(name):
    """A name as a person says it: "text edit" is TextEdit. Letters and
    digits of any script are kept. On a Mac set to Japanese, Notes calls
    itself メモ and Calculator 計算機, and kept to a to z every such name
    was nothing, the same nothing: asked to bring one, this brought them
    all. A name that is nothing even so, symbols alone, names no app by
    its squeeze (`bring`). Squeezed as the agent squeezes it, NFKC and
    then lower case: casefolded, Straße and Strasse were one name here and
    two there, so the bundle's name was left out of what is reported
    (`report`), and the agent could not find the app by it."""
    return re.sub(r"[\W_]", "", unicodedata.normalize("NFKC", name).lower())


def inside(point, r):
    return r[0] <= point[0] < r[0] + r[2] and r[1] <= point[1] < r[1] + r[3]


def mostly_on(frame, r):
    """Whether a window's middle is on a display. A window the person has
    parked half off the edge of their screen has its corner past the edge
    and its middle on their side, and it stays where they put it."""
    return inside((frame[0] + frame[2] / 2, frame[1] + frame[3] / 2), r)


def app_name(raw):
    """An app as a step names it: "TextEdit", "/Applications/TextEdit.app"."""
    return os.path.basename(str(raw).rstrip("/")).removesuffix(".app").strip().lower()


class Screen:
    def __init__(self):
        self.display = None
        self.id = None

    def make(self):
        try:
            D, VD, S, M = (
                objc.lookUpClass(n)
                for n in ("CGVirtualDisplayDescriptor", "CGVirtualDisplay", "CGVirtualDisplaySettings", "CGVirtualDisplayMode")
            )
        except objc.nosuchclass_error:
            return NO_WAY
        needed = (
            (D, "setMaxPixelsWide:"), (D, "setSerialNum:"), (VD, "initWithDescriptor:"),
            (VD, "applySettings:"), (VD, "displayID"), (S, "setModes:"), (M, "initWithWidth:height:refreshRate:"),
        )
        if not all(cls.instancesRespondToSelector_(sel) for cls, sel in needed):
            return CHANGED
        for serial in SERIALS:
            desc = D.alloc().init()
            desc.setName_(NAME)
            desc.setMaxPixelsWide_(WIDTH)
            desc.setMaxPixelsHigh_(HEIGHT)
            desc.setSizeInMillimeters_((WIDTH * 25.4 / 96, HEIGHT * 25.4 / 96))
            desc.setVendorID_(VENDOR)
            desc.setProductID_(PRODUCT)
            desc.setSerialNum_(serial)
            display = VD.alloc().initWithDescriptor_(desc)
            if display is None:
                continue
            settings = S.alloc().init()
            settings.setHiDPI_(0)
            settings.setModes_([M.alloc().initWithWidth_height_refreshRate_(WIDTH, HEIGHT, 60.0)])
            if not display.applySettings_(settings):
                display = None
                continue
            self.display, self.id = display, int(display.displayID())
            for _ in range(60):
                if rect_of(self.id)[2] > 0:
                    return None
                spin(0.05)
            return None
        return "macOS would not make the hidden screen"

    def bounds(self):
        return rect_of(self.id)

    def others(self):
        return [rect_of(d) for d in online() if d != self.id and Quartz.CGDisplayMirrorsDisplay(d) == 0]

    def keep_pointer_off(self):
        """Put the pointer back on the person's screens when it has crossed
        onto this one. Warping makes no event; the association call ends
        the quarter second in which the mouse would not move after it."""
        here = Quartz.CGEventGetLocation(Quartz.CGEventCreate(None))
        if not inside((here.x, here.y), self.bounds()):
            return
        back = nearest((here.x, here.y), self.others())
        if back is not None:
            Quartz.CGWarpMouseCursorPosition(Quartz.CGPoint(*back))
            Quartz.CGAssociateMouseAndMouseCursorPosition(True)

    def release(self):
        self.display = None
        spin(0.3)


class Keeper:
    """The apps whose windows live on the screen."""

    def __init__(self, screen):
        self.screen = screen
        self.kept = {}  # pid -> name
        self.known = {}  # pid -> every name it goes by
        self.kept_at = {}  # pid -> when it was kept
        self.full_names = {}  # pid -> the name its bundle has
        self.shown_at = {}  # pid -> when its first window showed, or a new one while it started
        self.last_windows = {}  # pid -> its windows at the last look, while it started
        self.counted = {}  # pid -> how many windows it listed at its last answer
        self.reported = None
        # The runs, by the agent's id for each: what it names, what the person
        # asked to see, the names of the apps that were the person's while it
        # went on (`theirs`: running when it began, started beside it,
        # brought to them), what its step in flight opens, how many of its
        # steps are in flight, whether a later step needs the keyboard where
        # this one left it, and the apps kept when its step began. One that
        # has ended stays for a moment (`until`), for a launch its last step
        # started. A run may keep what it names and is not theirs; nothing
        # any run asked for is kept.
        self.runs = {}
        # Every pid running when one of them began, or seen since.
        self.before = None
        self.front_before = None  # the app in front when a step began
        self.last_front = None  # the last app of theirs in front: not kept, nor a launch to keep
        self.grace_until = 0.0
        self.show_until = None  # when the windows a Bring shows must be back by (`shown`); None outside one
        self.ws = NSWorkspace.sharedWorkspace()
        self.me = None

    # -- the runs ------------------------------------------------------------

    def live(self):
        return [r for r in self.runs.values() if r["until"] is None]

    def busy(self):
        """A step is in flight, or a run holds the keyboard for its next
        one: the keyboard is the plan's, and nothing gives it back now."""
        return any(r["steps"] > 0 or r["hold"] for r in self.live())

    def stepping(self, pid):
        """A step is in flight in a run that names this kept app: a window
        it shows now is that step's doing. Not a run that only holds the
        keyboard between two steps, when no command of the plan's is
        running. Nor a step of a run that does not name it, one of two
        plans at once: that step tells other apps, and taken for its doing,
        a launch's main window shown meanwhile started nothing, and the app
        coming forward with it a moment later was brought to the person's
        screen."""
        names = self.known.get(pid, set())
        return any(r["steps"] > 0 and r["names"] & names for r in self.live())

    def run_names(self, key):
        out = set()
        for r in self.runs.values():
            out |= r[key]
        return out

    def prune(self, now):
        for rid in [rid for rid, r in self.runs.items() if r["until"] is not None and now > r["until"]]:
            del self.runs[rid]
        if not self.runs:
            self.before = None

    def mark_theirs(self, names):
        """These are the person's to every run going on: a new process
        under one of them (quit and opened again by a step) is theirs as
        the one before it was."""
        for run in self.runs.values():
            run["theirs"] |= names

    def owed(self, names):
        """Whether a run going on may keep a process that goes by these
        names: the run names it, and it was not the person's while the run
        went on."""
        return any(names & r["names"] and not names & r["theirs"] for r in self.runs.values())

    def note_theirs(self, run):
        """Every app running now that is not kept here is the person's to
        this run, by its process and by its name, whatever its kind: a
        menu-bar app too. Asked at the start of each run, after the
        launches the runs already going on are owed have been taken, so a
        run that begins beside another knows what the person opened in
        between.

        Two kinds of process are passed over. One that is not an app of
        its own (an extension, a service, a helper inside an app) adds no
        name: Messages' assistant extension is called Messages while the
        app is not running, and taken for it, no plan's Messages would
        ever be kept. And a launch a run going on is owed that is not yet
        an app with a Dock icon (a menu-bar app opening its window) is not
        this run's to count: take_launches judges it once it is one, as it
        would have with this run not begun."""
        began = self.before is not None
        if not began:
            self.before = set()
        for app in self.ws.runningApplications():
            pid = app.processIdentifier()
            if pid in self.kept:
                self.before.add(pid)
                continue
            names = self.names_of(app)
            if began and pid not in self.before and app.activationPolicy() != REGULAR and self.owed(names):
                continue
            self.before.add(pid)
            if self.an_app(app):
                run["theirs"] |= names

    # -- what is running -------------------------------------------------

    def running(self):
        return [a for a in self.ws.runningApplications() if a.activationPolicy() == REGULAR and not a.isTerminated()]

    def alive(self):
        """Every process that has not ended, whatever its kind. An app
        that gives up its Dock icon has not quit: Docker does when its
        dashboard closes, and opens it again in the same process."""
        return {a.processIdentifier() for a in self.ws.runningApplications() if not a.isTerminated()}

    @staticmethod
    def an_app(app):
        """Whether a process is an app of its own: one with a Dock icon,
        or the bundle of an app that is not inside another's (a menu-bar
        app). Not an extension (.appex), a service (.xpc), or a helper or
        login item an app carries inside its bundle, which can go by its
        app's name while the app itself is not running."""
        if app.activationPolicy() == REGULAR:
            return True
        url = app.bundleURL()
        path = str(url.path() or "") if url is not None else ""
        path = path.rstrip("/").lower()
        return path.endswith(".app") and ".app/" not in path[: -len(".app")]

    @staticmethod
    def bundle_name(app):
        """The name of the app's bundle, as `open -a` takes it."""
        url = app.bundleURL()
        last = str(url.lastPathComponent() or "") if url is not None else ""
        return last[: -len(".app")] if last.lower().endswith(".app") else None

    @staticmethod
    def names_of(app):
        out = set()
        if app.localizedName():
            out.add(str(app.localizedName()).lower())
        url = app.bundleURL()
        if url is not None and url.lastPathComponent():
            out.add(str(url.lastPathComponent()).lower().removesuffix(".app"))
        return out

    def seen_names(self):
        """Names of every app this run has looked at: one the person
        already had open, or one it saw start. Neither is waited for."""
        before = self.before or set()
        out = set()
        for app in self.running():
            if app.processIdentifier() in before:
                out |= self.names_of(app)
        return out

    def kept_names(self):
        out = set()
        for pid in self.kept:
            out |= self.known.get(pid, set())
        return out

    def front(self):
        app = self.ws.frontmostApplication()
        return app.processIdentifier() if app is not None else None

    def to_keep(self, pid):
        """Whether a process is a launch a run will keep and has not kept
        yet, by the rule take_launches keeps by. One can be in front before
        it is kept: a menu-bar app comes forward with its window before it
        has the Dock icon that gets it kept, and any launch can come
        forward between two steps, before a look. It is not where the
        person is. Noted as theirs, it would be kept a moment later, and
        the keyboard would have nowhere to go back to."""
        if self.before is None or pid in self.before or pid in self.kept:
            return False
        app = next((a for a in self.ws.runningApplications() if a.processIdentifier() == pid), None)
        if app is None:
            return False
        names = self.names_of(app)
        return self.owed(names) and not names & self.run_names("asked")

    def forget(self, pid):
        """A kept app that has gone, is the person's now, or lives in the
        menu bar. Nothing noted of it is left: a process number comes round
        again, and a launch given this one's must not be read by its
        windows, its names or its times."""
        self.kept.pop(pid, None)
        for table in (self.known, self.kept_at, self.shown_at, self.last_windows, self.counted, self.full_names):
            table.pop(pid, None)

    def settling(self, pid, now):
        """Whether a kept app's launch is still finishing: its first window
        has not shown and it was kept moments ago, or a window of its
        launch showed a moment ago. That is its first, or one it had not
        shown at the last look, while it was starting (`watch`): a splash
        comes first, and the main window it comes forward with can follow
        seconds later, in the splash's place or beside it. Coming forward
        now, it brought itself."""
        shown = self.shown_at.get(pid)
        if shown is None:
            return now - self.kept_at.get(pid, 0.0) < LAUNCHING
        return now - shown < SETTLE

    def watch(self, pid, now):
        """Note a kept app's windows while its launch may be finishing, at
        every look and as a step begins and ends. A window it had not shown
        at the last look starts its settling, its first or one more, unless
        it is one more and a step of a run that names the app is in flight
        (`stepping`). That one is the step's doing, a File > New, and is
        only noted: taken for the launch's, it held the app back from the
        person after the run.

        Only while it was kept less than LAUNCHING ago: what shows after
        that is not its launch, its first window no more than one more.
        Read for its first whenever that came, the window the person's
        click on its Dock icon opened, for an app kept with no window, was
        taken for its launch's however late the click, and the click was
        given back. Taken for its launch's, a window of theirs is to cost
        them LAUNCHING and SETTLE at most.

        Windows are told apart, not counted: a splash that the main window
        replaces between two looks is one window, then another. One window
        read twice is two AX elements, and == asks PyObjC for isEqual:,
        which is CFEqual for them: equal for one window, not for two
        (measured with the runtime's PyObjC 12.2.1).

        It goes by one read of every window the app lists, minimized and
        full screen among them. A read it gave no answer to changes
        nothing: taken for no window, the window it had was a new one at
        the next answer, its settling started again, and the person's click
        on it for SETTLE after was given back. One read, because a second,
        for the windows that can be moved, could give no answer where the
        first gave one; and every window it lists, because a window
        minimized and shown again is the window it was, not one more."""
        if now - self.kept_at.get(pid, 0.0) >= LAUNCHING:
            return
        wins = self.all_windows(pid)
        if wins is None:
            return
        before = self.last_windows.get(pid, [])
        if any(w not in before for w in wins) and (pid not in self.shown_at or not self.stepping(pid)):
            self.shown_at[pid] = now
        self.last_windows[pid] = wins

    def watch_all(self):
        now = time.time()
        for pid in list(self.kept):
            self.watch(pid, now)

    def report(self):
        """What is kept, as the agent shows it, sent when it changes. Each
        app by the name it calls itself (its menu bar's) and, when another
        once both are squeezed as the agent squeezes them, the name its
        bundle has, which is the one a person says and `open -a` takes:
        Visual Studio Code calls itself Code. And where the screen is,
        which moves when the person's displays are arranged again, and is
        sent again then.

        Its windows are every window it lists, minimized and full screen
        among them, which are what keep an app with no Dock icon (`look`):
        counting only the ones that can be moved, an app kept for its
        minimized window was listed with none. At a read it gave no answer
        to, it has the number it had."""
        apps = []
        for pid, name in sorted(self.kept.items(), key=lambda kv: kv[1].lower()):
            wins = self.all_windows(pid)
            if wins is not None:
                self.counted[pid] = len(wins)
            entry = {"pid": pid, "name": name, "windows": self.counted.get(pid, 0)}
            full = self.full_names.get(pid)
            if full and squeezed(full) != squeezed(name):
                entry["full"] = full
            apps.append(entry)
        try:
            bounds = [float(v) for v in self.screen.bounds()]
        except Exception:  # noqa: BLE001 - where it is is a courtesy to the agent
            bounds = None
        if (apps, bounds) != self.reported:
            self.reported = (apps, bounds)
            send({"event": "apps", "apps": apps, **({"bounds": bounds} if bounds else {})})
        return apps

    # -- windows -----------------------------------------------------------

    @staticmethod
    def all_windows(pid):
        """Every window an app lists, minimized and full screen among them,
        or None when it gave no answer. An app can say it has none with an
        error as well as with an empty list (`NO_WINDOW`): taken for no
        answer, one that did was held until it quit, and what it showed
        from its menu bar item was put here. One that has no list of
        windows at all could not have had a window moved here either. Any
        other error is no answer: busy past the half second
        (kAXErrorCannotComplete), this process's Accessibility access taken
        away (kAXErrorAPIDisabled), or gone."""
        app = AS.AXUIElementCreateApplication(pid)
        AS.AXUIElementSetMessagingTimeout(app, 0.5)
        err, wins = AS.AXUIElementCopyAttributeValue(app, AS.kAXWindowsAttribute, None)
        if err in NO_WINDOW:
            return []
        return list(wins) if err == 0 and wins is not None else None

    def windows(self, pid):
        """The windows of an app that can be moved: neither minimized nor
        full screen. One that gave no answer has none to move this time."""
        return [win for win in self.all_windows(pid) or [] if not self.minimized(win) and not self.full_screen(win)]

    @staticmethod
    def minimized(win):
        return attr(win, AS.kAXMinimizedAttribute) is True

    @staticmethod
    def full_screen(win):
        return attr(win, "AXFullScreen") is True

    @staticmethod
    def frame(win):
        pos, size = attr(win, AS.kAXPositionAttribute), attr(win, AS.kAXSizeAttribute)
        if pos is None or size is None:
            return None
        ok_p, p = AS.AXValueGetValue(pos, AS.kAXValueCGPointType, None)
        ok_s, s = AS.AXValueGetValue(size, AS.kAXValueCGSizeType, None)
        if not (ok_p and ok_s):
            return None
        return (p.x, p.y, s.width, s.height)

    @staticmethod
    def move(win, x, y, w=None, h=None):
        if w is not None and h is not None:
            AS.AXUIElementSetAttributeValue(win, AS.kAXSizeAttribute, AS.AXValueCreate(AS.kAXValueCGSizeType, Quartz.CGSize(w, h)))
        err = AS.AXUIElementSetAttributeValue(win, AS.kAXPositionAttribute, AS.AXValueCreate(AS.kAXValueCGPointType, Quartz.CGPoint(x, y)))
        return err == 0

    def onto_screen(self, pid):
        """Every window of a kept app that is not on the screen, put on it."""
        r = self.screen.bounds()
        for i, win in enumerate(self.windows(pid)):
            f = self.frame(win)
            if f is None or mostly_on(f, r):
                continue
            w, h = min(f[2], r[2] - 80), min(f[3], r[3] - 80)
            offset = 40 + 30 * (i % 8)
            resized = (w, h) != (f[2], f[3])
            self.move(win, r[0] + offset, r[1] + offset, w if resized else None, h if resized else None)

    def person_screen(self):
        """The person's display under the pointer, or the main one."""
        here = Quartz.CGEventGetLocation(Quartz.CGEventCreate(None))
        theirs = [d for d in online() if d != self.screen.id and Quartz.CGDisplayMirrorsDisplay(d) == 0]
        for d in theirs:
            if inside((here.x, here.y), rect_of(d)):
                return rect_of(d)
        main = Quartz.CGMainDisplayID()
        return rect_of(main if main != self.screen.id else (theirs[0] if theirs else main))

    def shown(self, win):
        """Whether a window can be moved now, made an ordinary window first
        when it is minimized or full screen: neither can be moved as it is.
        Which of an app's windows are shown is for the caller to say
        (`bring`). A full-screen window is taken out of full screen
        wherever it is: on the person's own display that leaves it a window
        there, a press of its green button from full screen again, and left
        as it was on the hidden screen, nobody could see it.

        It is waited for until it says it is an ordinary window again:
        moved while still on its way back, it could land where the way back
        ends. The wait ends at one moment for every window of the Bring it
        is shown for, SHOW_WAIT after that began (`show_until`), and
        SHOW_WAIT after it began for one shown alone: waited for SHOW_WAIT
        each, seven windows that did not come back held a Bring, and the
        main loop with it, past the agent's wait for the answer. The wait
        turns the run loop, as every wait here does (`spin`), and keeps the
        pointer off this screen, which the main loop cannot do while it
        waits. One that has not come back by then is left. Its app is the
        person's by then, and when the window does come back on the hidden
        screen, the look for strays moves it to theirs.

        While the session is locked it is asked back and not waited for:
        macOS moves nothing then, so the move a wait ended in would be
        refused, and a run started from the phone that asked for the app
        had its start answered late. When it comes back, at unlock, the
        look for strays moves it as it moves any; one left full screen on
        the hidden screen is asked out again there (`strays`)."""
        aside = [key for key in (AS.kAXMinimizedAttribute, "AXFullScreen") if attr(win, key) is True]
        for key in aside:
            AS.AXUIElementSetAttributeValue(win, key, False)
        end = self.show_until if self.show_until is not None else time.time() + SHOW_WAIT
        while any(attr(win, key) is True for key in aside):
            if locked() or time.time() >= end:
                return False
            self.screen.keep_pointer_off()
            spin(0.1)
        return True

    def to_person(self, win, r, i=0):
        if not self.shown(win):
            return False
        f = self.frame(win)
        if f is None:
            return False
        # Clear of the menu bar and the Dock, which this side cannot see.
        w, h = min(f[2], r[2] - 80), min(f[3], r[3] - 160)
        x = r[0] + max(40, (r[2] - w) / 2) + 30 * (i % 8)
        y = r[1] + max(60, (r[3] - h) / 2) + 30 * (i % 8)
        resized = (w, h) != (f[2], f[3])
        return self.move(win, x, y, w if resized else None, h if resized else None)

    @staticmethod
    def forward(pid, win=None):
        app = AS.AXUIElementCreateApplication(pid)
        AS.AXUIElementSetMessagingTimeout(app, 1.0)
        if win is not None:
            AS.AXUIElementPerformAction(win, AS.kAXRaiseAction)
            AS.AXUIElementSetAttributeValue(win, AS.kAXMainAttribute, True)
        AS.AXUIElementSetAttributeValue(app, AS.kAXFrontmostAttribute, True)

    def give_back(self):
        """The keyboard to the app the person was in, when a kept app has
        it. The same act as the bridge's menu step (give_back). That is
        the last app of theirs seen in front, which follows them when they
        move to another app while a long step runs; the one in front when
        the step began if that one is gone. Of any kind: a menu-bar app's
        window, Spotlight's, is where they were typing too. Never an app
        kept here. An app is not noted as theirs while it is kept, or while
        it is a launch a run will keep (`to_keep`), but a process number can
        come round again: the app noted quits, and a launch kept since is
        given its number."""
        front = self.front()
        if front is None or front not in self.kept:
            return
        alive = self.alive()
        for to in (self.last_front, self.front_before):
            if to is not None and to != front and to in alive and to not in self.kept:
                self.forward(to)
                return

    def bring(self, which=None, pids=None, forward=True, came=False):
        """Kept apps onto the person's screen, and let go: the one named,
        the processes given, or all of them. Brought forward unless asked
        not to, because "bring it here" is asking to see it. A name is
        matched as written first, the name an app calls itself or its
        bundle's: that is what the agent sends, the name this reported, and
        an app called by symbols alone (★) is found only so. Squeezed only
        when that finds none, and then a name of symbols alone names none:
        squeezed, it is nothing, and so is the name of every app called by
        symbols alone.

        Which windows come with an app is read off one read of every window
        it lists. A minimized one stays in the Dock, as it does when the
        person clicks the Dock icon of an app that has a window. Brought
        every time, the documents an app had reopened minimized came up
        beside the one it was showing, when it was brought, when the screen
        was turned off, and when a run asked for the app. A full-screen one
        always comes, made an ordinary window on the way (`shown`): left as
        it was on the hidden screen, it is in a space nobody sees. The
        windows of one Bring share one wait (`show_until`).

        Brought forward by Enio's own Bring (the menu's Bring here and
        Bring all, the person's words, POST /screen: the bring command)
        with no window that is not minimized, the first minimized one it
        lists comes, as a click on its Dock icon brings one back then:
        left there, the app took the keyboard with nothing to type into.
        One pressed while a window the person clicked in the Dock is still
        on its way back finds that window minimized too, so the first comes
        as well and is made main over it, and both end on their screen. It
        can happen up to a look after the click, or for the whole way back
        while a step, the moment after one, or a launch that is settling
        keeps the app here. Telling the two apart needs to know how long
        macOS takes, which is what the look, below, declines to guess.

        An app that `came` forward by itself, the one the look brings, has
        none asked back. Somebody brought it forward, the person by its
        Dock icon, a window's thumbnail there or in its Dock menu, or
        Command-Tab, or a script, and macOS does on the hidden screen what
        it does on theirs: with every window minimized, the Dock icon
        brings back one window, the one AppKit chooses, a thumbnail or the
        Dock menu brings back that window, and Command-Tab none. The look
        cannot tell these apart, because a window on its way back from the
        Dock reads as minimized for a moment after its app is in front, and
        the first window asked back then was one nobody clicked, made main
        over the one they did. Waiting first for a window to come back was
        no answer: how long macOS takes was not measured, and a way back
        longer than the wait had the first window asked back all the same.
        What macOS brings back comes where it was, on the hidden screen,
        and the app is theirs by then, so the look for strays moves it to
        their screen at its next look.

        The window raised and made main is the first that came to the
        person's screen. The first the app lists can be one left in the
        Dock, or one that did not come back in time, and raised, it was
        made main while the one they could see was not."""
        chosen = [p for p in self.kept if pids is None or p in pids]
        if which is not None:
            named = [p for p in chosen if which in (self.kept[p], self.full_names.get(p))]
            if not named:
                want = squeezed(which)
                named = [p for p in chosen if want and want in (squeezed(self.kept[p]), squeezed(self.full_names.get(p) or self.kept[p]))]
            chosen = named
        r = self.person_screen()
        brought = []
        self.show_until = time.time() + SHOW_WAIT
        try:
            for kept in chosen:
                name = self.kept[kept]
                wins = self.all_windows(kept) or []
                showing = [win for win in wins if not self.minimized(win)]
                if forward and not came and not showing:
                    showing = wins[:1]
                moved = [win for i, win in enumerate(showing) if self.to_person(win, r, i)]
                # The person's now, by its name too: a run still going on
                # that quits it and opens it again must not take it back.
                # (Its process was noted when it started, so that is not
                # taken either.) A run that begins after it is quit may.
                self.mark_theirs(self.known.get(kept, set()))
                self.forget(kept)
                if forward:
                    self.forward(kept, moved[0] if moved else None)
                brought.append(name)
        finally:
            self.show_until = None
        self.report()
        return brought

    # -- one look ------------------------------------------------------------

    def take_launches(self):
        """Apps a run started that are its to keep."""
        if self.before is None:
            return []
        asked = self.run_names("asked")
        took = []
        for app in self.running():
            pid = app.processIdentifier()
            if pid in self.before or pid in self.kept or pid == self.me:
                continue
            names = self.names_of(app)
            # A run's own: one it names, that was not the person's while it
            # went on. A new process of an app of theirs (quit and opened
            # again by a step) is theirs, as the one before it was.
            if self.owed(names) and not names & asked:
                self.kept[pid] = str(app.localizedName() or next(iter(names)))
                self.known[pid] = names
                self.kept_at[pid] = time.time()
                self.full_names[pid] = self.bundle_name(app)
                took.append(self.kept[pid])
            else:
                # Started beside the runs but not theirs, or asked for: the
                # person's, and so is the next process under its name.
                self.mark_theirs(names)
            self.before.add(pid)
        return took

    def release(self, asked):
        """Kept apps the person now asks to see: theirs again, on their
        screen. Not brought forward: the run that asked for one opens it,
        as it would have on their screen. One Bring for all of them, so
        their windows share its one wait."""
        pids = {pid for pid in self.kept if self.known.get(pid, set()) & asked}
        return self.bring(pids=pids, forward=False) if pids else []

    def strays(self):
        """Windows of apps that are not kept, found on the screen: put on
        the person's. An app restores a window where it last was, which can
        be here, and macOS brings a window back from the Dock where it was,
        for an app the look has just let go (`bring`, came): left here,
        nobody could see it.

        A full-screen one here is asked out of full screen and not waited
        for, and the next look moves it as an ordinary window. Nothing else
        would ever move it: an app the person clicks while it is too busy
        to answer is let go with its window full screen here, and an app of
        theirs can restore a window full screen where it last was. Whether
        the window server lists a full-screen window here among the ones on
        the screen was not measured: an app it lists nothing of here is not
        looked at."""
        r = self.screen.bounds()
        listed = Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionOnScreenOnly, Quartz.kCGNullWindowID) or []
        owners = set()
        for info in listed:
            if info.get("kCGWindowLayer", 0) != 0:
                continue
            pid = int(info.get("kCGWindowOwnerPID", 0))
            b = info.get("kCGWindowBounds") or {}
            frame = (b.get("X", -1e9), b.get("Y", -1e9), b.get("Width", 0), b.get("Height", 0))
            if pid and pid not in self.kept and pid != self.me and mostly_on(frame, r):
                owners.add(pid)
        if not owners:
            return
        to = self.person_screen()
        for pid in owners:
            ordinary = []
            for win in self.all_windows(pid) or []:
                if self.minimized(win):
                    continue
                f = self.frame(win)
                if f is None or not mostly_on(f, r):
                    continue
                if self.full_screen(win):
                    # How AX reports a full-screen window's frame was not
                    # measured: as the space it fills, or as the frame it
                    # had before. Either is on the display it went full
                    # screen on, the one that held it, and this screen
                    # shares no point with the person's displays, so a
                    # window full screen on one of theirs is never read as
                    # on this one.
                    AS.AXUIElementSetAttributeValue(win, "AXFullScreen", False)
                else:
                    ordinary.append(win)
            for i, win in enumerate(ordinary):
                self.to_person(win, to, i)

    def look(self):
        # Forgotten once it has quit. Forgotten while a run goes on because
        # it gave up its Dock icon, it would not be kept again when it took
        # one back, its process being among those already judged, and the
        # window a step opened then would be moved to the person's screen
        # as a stray. With no run left, one with neither a Dock icon nor a
        # window is let go: it lives in the menu bar now, and kept, it was
        # listed with no window, brought forward last by Bring all with
        # nothing to type into, and what it showed from its menu bar item
        # was put here. It is let go on its own answer that it has none, a
        # window minimized or full screen counted: an app busy past the half
        # second answers nothing, and taken for none, its window here went
        # to the person's screen with the next look for strays. An ended
        # run still waiting for its last launch is left: its last step may
        # be what closed the window, or what opens it again. Only once
        # `prune` has let every run go.
        alive = self.alive()
        idle = not self.runs
        regular = {a.processIdentifier() for a in self.running()} if idle else set()
        for pid in [p for p in self.kept if p not in alive or (idle and p not in regular and self.all_windows(p) == [])]:
            self.forget(pid)
        self.take_launches()
        now = time.time()
        for pid in list(self.kept):
            self.onto_screen(pid)
            self.watch(pid, now)
        front = self.front()
        if front is not None and front not in self.kept and not self.to_keep(front):
            self.last_front = front
        elif front in self.kept and not self.busy():
            if now <= self.grace_until or self.settling(front, now):
                # Just after a step, or while its own launch is finishing:
                # an app a step opened bringing itself forward.
                self.give_back()
            else:
                # Nothing in hand brought it forward: the person did, or a
                # script this was not told of. Given the keyboard back
                # instead, that script's next keys would land in the
                # person's app; left here, the person's would land where
                # they cannot see. What comes back from the Dock with it is
                # what came forward with it, macOS's doing (`bring`).
                self.bring(pids={front}, came=True)
        self.report()


def names(msg, key):
    return {app_name(n) for n in msg.get(key) or [] if isinstance(n, str) and app_name(n)}


def live_run(keeper, msg):
    """The run a command is about, while it goes on. One this has not
    heard start, or that has ended, is told nothing: its start was
    refused, or came after its end."""
    rid = msg.get("run")
    run = keeper.runs.get(rid) if isinstance(rid, int) and not isinstance(rid, bool) else None
    return run if run is not None and run["until"] is None else None


def answer(keeper, screen, msg):
    """One command from the agent, and what to answer. Raises for one that
    cannot be done: the caller answers that it was refused."""
    cmd = msg.get("cmd")
    if cmd == "state":
        return {"apps": keeper.report(), "bounds": list(screen.bounds()), "run": bool(keeper.live()), "locked": locked()}
    if cmd == "run-start":
        rid = msg.get("run")
        if not isinstance(rid, int) or isinstance(rid, bool):
            raise ValueError("a run needs an id")
        # What the runs going on started is theirs to keep first; then
        # everything else running is the person's to this one, whatever its
        # kind: a menu-bar app they had running, or started while another
        # run went on, is theirs when a plan opens its window.
        keeper.take_launches()
        run = {"names": names(msg, "names"), "asked": names(msg, "asked"), "theirs": set(), "expect": set(), "steps": 0, "hold": False, "at": set(), "told": False, "until": None}
        keeper.note_theirs(run)
        keeper.runs[rid] = run
        # An app the person asks for is theirs, one an earlier run kept too.
        return {"released": keeper.release(run["asked"])}
    if cmd == "step-start":
        run = live_run(keeper, msg)
        if run is None:
            return {}
        if not keeper.busy():
            # Where the person is as the step begins: the app in front when
            # it is theirs, which no look may have seen yet if they moved a
            # moment ago; else the last of theirs that was. Not a launch a
            # run will keep (`to_keep`), which can have come forward since
            # the last step ended, before any look. It is passed over, not
            # kept here: kept here, it would be one of the apps this step
            # began with, and the step's end would not wait for its first
            # window.
            front = keeper.front()
            if front is not None and front not in keeper.kept and not keeper.to_keep(front):
                keeper.last_front = front
            keeper.front_before = keeper.last_front
        # What the kept apps show as the step begins, which no look may
        # have seen yet, is judged before the step counts: a window that
        # came before it is not its doing, and can be a launch's own.
        keeper.watch_all()
        run["steps"] += 1
        run["told"] = True
        # Everything the step opens is waited for, an app the person asked
        # to see too: started late, after this run's last look, it would be
        # nobody's, and a run going on beside this one that names it would
        # keep it.
        run["expect"] = names(msg, "opens") & (run["names"] | run["asked"])
        run["at"] = set(keeper.kept)
        return {}
    if cmd == "step-end":
        run = live_run(keeper, msg)
        if run is None:
            return {"kept": []}
        took = keeper.take_launches()
        # `open -g` returns before the app has started: wait for an app
        # the step opened, and then for the first window of every app
        # kept since the step began (a look between the step's command
        # and this one may have kept it first), so it is put here before
        # the next step and before anybody sees it. The pointer is kept
        # off the screen meanwhile, as the main loop does.
        pointer = not locked()
        end = time.time() + LAUNCH_WAIT
        while run["expect"] - keeper.kept_names() - keeper.seen_names() and time.time() < end:
            spin(0.1)
            if pointer:
                screen.keep_pointer_off()
            took += keeper.take_launches()
        end = time.time() + WINDOW_WAIT
        while time.time() < end and not all(keeper.windows(p) for p in set(keeper.kept) - run["at"]):
            spin(0.1)
            if pointer:
                screen.keep_pointer_off()
            took += keeper.take_launches()
        if not locked():
            for pid in list(keeper.kept):
                keeper.onto_screen(pid)
        # What the kept apps show by now is noted while the step still
        # counts: a window its last command made in an app its run names,
        # which no look may have seen yet, is its doing, and must not start
        # anything once it is over. A first window still starts its app's
        # settling (`watch`).
        keeper.watch_all()
        run["steps"] = max(0, run["steps"] - 1)
        run["hold"] = msg.get("hold") is True
        run["expect"] = set()
        if not keeper.busy():
            keeper.give_back()
        keeper.grace_until = time.time() + GRACE
        keeper.report()
        return {"kept": took}
    if cmd == "run-end":
        run = live_run(keeper, msg)
        if run is None:
            return {}
        # A step that failed leaves its run holding, and one the agent
        # stopped telling about leaves it in flight: the keyboard is
        # given back now. A last step's launch can still be finishing,
        # so its app is looked for a little longer.
        left = run["steps"] > 0 or run["hold"]
        # What the kept apps show by now is noted before the run's steps
        # stop counting, as at a step's end: a step the agent stopped
        # telling about was in flight until now, and a window it made is
        # its doing. A run that only held the keyboard has no step to count,
        # and what showed while it held is judged as a look would judge it.
        keeper.watch_all()
        run.update(steps=0, hold=False, expect=set(), until=time.time() + GRACE)
        if not run["told"]:
            # No step of it was told: its start came too late and the
            # agent ran it on the person's screen, so nothing of it is
            # looked for.
            del keeper.runs[msg["run"]]
            keeper.prune(time.time())
        if left and not keeper.busy():
            keeper.give_back()
            keeper.grace_until = time.time() + GRACE
        return {}
    if cmd == "bring":
        which = msg.get("app")
        which = which if isinstance(which, str) and which.strip() else None
        return {"brought": keeper.bring(which, forward=msg.get("forward") is not False)}
    raise ValueError(f"no command {cmd!r}")


def main():
    if not AS.AXIsProcessTrusted():
        send({"event": "failed", "error": "Enio has no Accessibility access, which moving windows between screens needs (System Settings, Privacy & Security, Accessibility)"})
        return 1
    screen = Screen()
    why = screen.make()
    if why:
        send(failure(why))
        return 1
    keeper = Keeper(screen)
    keeper.me = os.getpid()
    send({"event": "ready", "display": screen.id, "bounds": list(screen.bounds())})

    lines = queue.Queue()

    def read():
        for line in sys.stdin:
            lines.put(line)
        lines.put(None)

    threading.Thread(target=read, daemon=True).start()
    stop = {"now": False}

    def on_signal(_signum, _frame):
        stop["now"] = True

    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, on_signal)

    last_look = last_strays = 0.0
    while not stop["now"]:
        spin(0.1)
        while True:
            try:
                line = lines.get_nowait()
            except queue.Empty:
                break
            if line is None:
                stop["now"] = True
                break
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if not isinstance(msg, dict):
                continue
            try:
                send({"id": msg.get("id"), "ok": True, **answer(keeper, screen, msg)})
            except Exception as err:  # noqa: BLE001 - one bad command must not end the screen
                send({"id": msg.get("id"), "ok": False, "error": str(err)})
        if stop["now"]:
            break
        if not Quartz.CGDisplayIsOnline(screen.id):
            send({"event": "gone"})
            return 1
        now = time.time()
        try:
            keeper.prune(now)
            # Locked, macOS moves nothing and nobody is at the pointer.
            if locked():
                continue
            screen.keep_pointer_off()
            if now - last_look >= LOOK_EVERY:
                last_look = now
                keeper.look()
            if now - last_strays >= STRAYS_EVERY:
                last_strays = now
                keeper.strays()
        except Exception:  # noqa: BLE001 - a look that fails is tried again next time
            pass
    screen.release()
    return 0


if __name__ == "__main__":
    sys.exit(main())
