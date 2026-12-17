#!/usr/bin/env python3
"""
The accessibility tree, read and pressed directly.

enio reaches the tree through AppleScript's System Events, which is the
obvious door and not the only one. Some apps are invisible through it:
Calculator reports zero windows to System Events while sitting on screen, so
no click could ever reach it, and the error it returns (-1719) is the same
code System Events uses for a missing permission -- a wall that also
misdiagnoses itself.

The same tree through the AXUIElement API answers immediately: one window,
every button named, and a press that works. So the ceiling was never the
accessibility tree, it was the intermediary.

Kept as a separate process rather than a native module on purpose. A native
addon has to be built per Node version and per architecture, and this is a
capability that must degrade rather than fail -- if pyobjc is missing or
macOS refuses, the caller falls back to AppleScript and everything that
worked before still works.

Several techniques here are mined from Peekaboo (openclaw/Peekaboo, MIT),
which drives the same API from Swift: batched attribute reads, messaging
timeouts instead of hangs, press-action verification, focused-window
resolution, identifier/descendant label fallbacks, and typing through the
element's own attributes rather than synthesizing keystrokes (Peekaboo sets
kAXValueAttribute; settext sets the selected text, so the text goes in at
the cursor). What was deliberately not taken: its opaque element IDs (names
are enio's protocol), and its private-API event posting (SLEventPostToPid)
-- see DECISIONS.md.

Output is JSON on stdout, always: the caller should never have to parse prose
to find out whether something happened.

Two commands are not the accessibility tree: whether the screen is locked,
and a screenshot through ScreenCaptureKit that leaves Enio's own window out.
They are here because they need the same interpreter and the same pyobjc,
and each imports what it uses when it runs, so a Mac without ScreenCaptureKit
still has every other command. What this file runs on is pinned in
requirements-bridge.txt.

Usage:
    ax_bridge.py tree    <app> [--depth N]
    ax_bridge.py press   <app> <element name>
    ax_bridge.py menu    <app> "<Menu> > <Item>"
    ax_bridge.py settext <app> <text> [--field <element name>]
    ax_bridge.py locked
    ax_bridge.py capture <png path> [--window] [--leave-out <app name>]
"""

import json
import time
import re
import sys

try:
    import ApplicationServices as AS
    from AppKit import NSWorkspace
except ImportError:  # pragma: no cover - the caller checks availability first
    print(json.dumps({"ok": False, "error": "pyobjc is not installed"}))
    sys.exit(1)


def fail(message):
    print(json.dumps({"ok": False, "error": message}))
    sys.exit(1)


def pid_for(app_name):
    """The pid of a running app, matched the way people name apps.

    Exact first, then case-insensitive, then unique prefix -- the same
    resolution order the TypeScript side uses, so "calculator" means the same
    thing on both sides of the bridge.
    """
    running = [
        a for a in NSWorkspace.sharedWorkspace().runningApplications()
        if a.localizedName()
    ]
    for match in (
        lambda a: a.localizedName() == app_name,
        lambda a: a.localizedName().lower() == app_name.lower(),
        lambda a: a.localizedName().lower().startswith(app_name.lower()),
    ):
        hits = [a for a in running if match(a)]
        if len(hits) == 1:
            return hits[0].processIdentifier(), hits[0].localizedName()
    return None, None


def attr(element, key):
    err, value = AS.AXUIElementCopyAttributeValue(element, key, None)
    return value if err == 0 else None


# kAXIdentifierAttribute exists in the headers but not every pyobjc build
# exports the constant; the literal is the attribute's actual name.
IDENTIFIER_ATTR = getattr(AS, "kAXIdentifierAttribute", "AXIdentifier")

# Everything a tree row or a press decision needs, fetched in ONE IPC
# round-trip per element via AXUIElementCopyMultipleAttributeValues. The
# per-attribute loop this replaces paid a round-trip per key -- a label alone
# cost up to three -- and IPC, not computation, is where a tree walk's time
# goes. (Technique from Peekaboo's AXDescriptorReader.)
BATCH_KEYS = [
    AS.kAXTitleAttribute,
    AS.kAXDescriptionAttribute,
    AS.kAXValueAttribute,
    AS.kAXRoleDescriptionAttribute,
    AS.kAXRoleAttribute,
    AS.kAXSubroleAttribute,
    AS.kAXEnabledAttribute,
    IDENTIFIER_ATTR,
    AS.kAXChildrenAttribute,
]


def _text(v):
    """A usable string, or None. Batch reads hand back AXValue error
    placeholders for absent attributes; the type check is what filters them."""
    return v.strip() if isinstance(v, str) and v.strip() else None


def read(element):
    """One element's attributes as a dict, one round-trip when possible."""
    err, values = AS.AXUIElementCopyMultipleAttributeValues(element, BATCH_KEYS, 0, None)
    if err != 0 or values is None or len(values) != len(BATCH_KEYS):
        values = [attr(element, k) for k in BATCH_KEYS]
    title, desc, value, role_desc, role, subrole, enabled, ident, children = values
    if children is None or isinstance(children, (str, bool, int, float)) or not hasattr(children, "__len__"):
        children = []
    return {
        "title": _text(title),
        "desc": _text(desc),
        "value": _text(value),
        "role_desc": _text(role_desc),
        "role": _text(role),
        "subrole": _text(subrole),
        # Unknown reads as enabled: over-filtering hides real controls, and a
        # press on a genuinely disabled one still fails honestly.
        "enabled": enabled not in (False, 0),
        "ident": _text(ident),
        "children": children,
    }


def cleaned_identifier(ident):
    """A developer identifier as a human label: "save-button" -> "save button".

    Skipped when it reads as generated noise -- a UUID row is not a name
    anyone can ask for.
    """
    if not ident or re.fullmatch(r"[0-9a-fA-F:-]{8,}", ident):
        return None
    return _text(re.sub(r"[-_.:]+", " ", ident))


# Roles worth paying extra round-trips to name when they carry no label of
# their own -- an unlabeled toolbar button usually holds its caption in a
# static-text child. Containers are excluded: naming a group after its first
# text would put misleading rows in the list.
DESCENDANT_LABEL_ROLES = {"AXButton", "AXLink", "AXMenuButton", "AXPopUpButton"}


def descendant_label(element):
    """A label assembled from textual children, bounded hard."""
    texts, frontier, visited = [], [element], 0
    for _ in range(3):
        nxt = []
        for parent in frontier:
            visited += 1
            if visited > 30 or len(texts) >= 4:
                break
            for kid in attr(parent, AS.kAXChildrenAttribute) or []:
                node = read(kid)
                if node["role"] == "AXStaticText":
                    label = node["value"] or node["title"]
                    if label:
                        texts.append(label)
                nxt.append(kid)
        if not nxt or len(texts) >= 4:
            break
        frontier = nxt
    return _text(" ".join(texts)) or None


def label_of(node, element=None):
    """What a person would call this element.

    Title, then description, then value; then the cleaned developer
    identifier; then, for button-ish roles only, text found in descendants.
    An element with none of these is not something anyone can ask for by
    name.
    """
    label = node["title"] or node["desc"] or node["value"] or cleaned_identifier(node["ident"])
    if not label and element is not None and node["role"] in DESCENDANT_LABEL_ROLES:
        label = descendant_label(element)
    return label[:80] if label else None


# Roles that advertise AXPress on some apps but are never what a person means
# by a name -- pressing the scroll area that *contains* Save is not clicking
# Save. (Set from Peekaboo's nonPressableContainerRoles.)
CONTAINER_ROLES = {
    "AXGroup", "AXScrollArea", "AXWebArea", "AXWindow",
    "AXLayoutArea", "AXRadioGroup", "AXApplication",
}


def supports_press(element):
    err, actions = AS.AXUIElementCopyActionNames(element, None)
    if err != 0 or actions is None:
        # Unknown is not "no": some apps refuse the action-names read while
        # accepting the press itself.
        return True
    return AS.kAXPressAction in list(actions)


def front_window(app):
    """The window the user would say they are looking at.

    windows[0] -- the old behaviour -- is not reliably the front window; the
    focused window is, with the main window and then the raw list as the
    degrade path.
    """
    for key in (AS.kAXFocusedWindowAttribute, AS.kAXMainWindowAttribute):
        win = attr(app, key)
        if win is not None:
            return win
    windows = attr(app, AS.kAXWindowsAttribute) or []
    return windows[0] if windows else None


def walk(root, depth_limit, budget):
    """Breadth-first, bounded, the same shape as the AppleScript walk.

    Bounded for the reason recorded there: a browser's tree is effectively
    unbounded, and a list past a few hundred rows has stopped being something
    to choose from. Disabled controls are left out -- a row the press would
    refuse is noise in a list that exists to be chosen from.

    The menu bar is never descended into. Some apps (Calculator) hang it off
    the same element the walk starts from, and its rows are the wrong list
    twice over: menus belong to the menu_items recipe, and the Apple menu it
    starts with is where Shut Down and Log Out live -- names that must not
    appear in a closed list meant for choosing window controls from.
    """
    rows, seen, frontier = [], 0, [root]
    for _ in range(depth_limit):
        nxt = []
        for parent in frontier:
            seen += 1
            if seen > budget:
                return rows, True
            for kid in attr(parent, AS.kAXChildrenAttribute) or []:
                node = read(kid)
                if node["role"] == "AXMenuBar":
                    continue
                label = label_of(node, kid)
                if label and node["enabled"]:
                    role = node["role_desc"] or node["role"] or "element"
                    rows.append(f"{role}: {label}")
                nxt.append(kid)
        if not nxt:
            break
        frontier = nxt
    return rows, False


def find(root, wanted, depth_limit, budget, pressable=False):
    """The element called `wanted`, or (None, reason).

    With pressable=True, a matching element must be enabled, must not be a
    container role, and should support AXPress -- and when only an
    unpressable match exists, the reason says what was actually found, so
    "found but disabled" never reads as "not there".
    """
    seen, frontier, rejected = 0, [root], None
    for _ in range(depth_limit):
        nxt = []
        for parent in frontier:
            seen += 1
            if seen > budget:
                return None, rejected
            for kid in attr(parent, AS.kAXChildrenAttribute) or []:
                node = read(kid)
                # Same exclusion as the walk: what cannot be listed must not
                # be pressable, or the two limits drift apart.
                if node["role"] == "AXMenuBar":
                    continue
                if label_of(node, kid) == wanted:
                    if not pressable:
                        return kid, None
                    if not node["enabled"]:
                        rejected = f'"{wanted}" is there but disabled right now'
                    elif node["role"] in CONTAINER_ROLES:
                        rejected = f'"{wanted}" is a {node["role_desc"] or "container"}, not a control'
                    elif not supports_press(kid):
                        rejected = f'"{wanted}" does not accept a press'
                    else:
                        return kid, None
                nxt.append(kid)
        if not nxt:
            break
        frontier = nxt
    return None, rejected


def do_settext(app, resolved, text, field, depth, budget):
    """Type where the cursor is, as a keyboard would -- no focus steal, no
    keystrokes.

    The AppleScript path types by bringing the app forward and synthesizing
    keystrokes into whatever ends up focused, which its own comment calls the
    worst possible failure for typing. This writes into the *named* element
    of the *named* app, frontmost or not, by setting its AXSelectedText: the
    selection is replaced, and an empty selection is the cursor, so the text
    goes in there and nothing else the field holds moves. It is the field's
    own editor doing the insert, so the app hears of it as it hears of
    typing: a search field searches, a text view can undo it.

    It used to set kAXValueAttribute, which replaces everything the field
    holds. With no field named the target is the app's focused element, and
    in an app a plan opened behind the person's windows that can be a
    document of theirs the app reopened at launch: one step would have
    replaced its whole text with nobody looking.

    Two structural guarantees the keystroke path cannot offer: a secure text
    field is refused by role, so this command cannot type into a password
    field even if asked; and a field that takes text neither way errors by
    name instead of typing into the void.
    """
    if field:
        window = front_window(app)
        if window is None:
            fail(f"{resolved} has no window open")
        element, why = find(window, field, depth, budget)
        if element is None:
            fail(why or f'no field named "{field}" in the front window of {resolved}')
        target_name = field
    else:
        element = attr(app, AS.kAXFocusedUIElementAttribute)
        if element is None:
            fail(f"{resolved} has no focused field to type into — name one with --field")
        target_name = "the focused field"

    node = read(element)
    if node["role"] == "AXSecureTextField" or node["subrole"] == "AXSecureTextField":
        fail("that is a password field — this will not type into it")

    from CoreFoundation import CFRangeMake

    def can_set(key):
        err, ok = AS.AXUIElementIsAttributeSettable(element, key, None)
        return err == 0 and bool(ok)

    def held():
        value = attr(element, AS.kAXValueAttribute)
        return value if isinstance(value, str) else None

    # AX ranges count UTF-16 units, as NSString does.
    def units(s):
        return len(s.encode("utf-16-le")) // 2

    def select(start, length):
        rng = AS.AXValueCreate(AS.kAXValueCFRangeType, CFRangeMake(start, length))
        if rng is not None:
            AS.AXUIElementSetAttributeValue(element, AS.kAXSelectedTextRangeAttribute, rng)

    before = held()
    insert_err = None
    if can_set(AS.kAXSelectedTextAttribute):
        # A search box holds a query, and a new search replaces the last one:
        # typed in after it, "eggs" made "milkeggs" in Dictionary's box. So
        # what it holds is selected first, as AppKit selects it when a search
        # field takes the keyboard. Every other field keeps the cursor or the
        # selection it has, which is the field's own choice of what typing
        # replaces.
        if node["subrole"] == "AXSearchField" and before and can_set(AS.kAXSelectedTextRangeAttribute):
            select(0, units(before))
        selected = attr(element, AS.kAXSelectedTextAttribute)
        insert_err = AS.AXUIElementSetAttributeValue(element, AS.kAXSelectedTextAttribute, text)
        # Chromium (Chrome, and so the Electron apps) calls AXSelectedText
        # settable, answers success, and changes nothing: tried on a page of
        # a scratch Chrome profile, in a text area with the cursor in it. So
        # an insert counts once the value is seen to change, and one not seen
        # within a second is an insert that cannot work, below. A value that
        # cannot be read cannot be checked, and the app is taken at its word.
        if insert_err == 0:
            arrived = before is None or selected == text or held() != before
            for _ in range(20):
                if arrived:
                    break
                time.sleep(0.05)
                arrived = held() != before
            if arrived:
                print(json.dumps({"ok": True, "app": resolved, "typed_into": target_name}))
                return 0

    # The whole value is set only where inserting cannot work, and only where
    # replacing loses nothing it should not:
    #
    # A one-line field with no cursor to insert at. AppKit's fields
    # (NSTextField, NSSearchField, NSComboBox, tried in a scratch window) take
    # AXSelectedText only while they are being edited, through their field
    # editor, so one named with --field that is not focused has none; given
    # the keyboard, each of them selected everything it held, so typing would
    # have replaced it too. Chromium's fields take no insert at all (above),
    # and setting the value of one was seen to work. What goes is one line.
    #
    # An empty field, where there is nothing to replace.
    #
    # Anything else that takes no text at a cursor (a text area holding text,
    # in Chromium or wherever an insert does not arrive) is refused rather
    # than replaced: replacing it is the failure this function exists to stop.
    if not can_set(AS.kAXValueAttribute):
        if insert_err not in (None, 0):
            fail(f"could not set the text (AX error {insert_err})")
        fail(f'{target_name} in {resolved} does not accept text this way')
    empty = held() == ""
    if not empty and node["role"] not in ("AXTextField", "AXComboBox"):
        if insert_err not in (None, 0):
            fail(f"could not set the text (AX error {insert_err})")
        fail(
            f"{target_name} in {resolved} does not accept text this way: it takes no text "
            "at a cursor, and setting its whole value would replace what it holds"
        )

    err = AS.AXUIElementSetAttributeValue(element, AS.kAXValueAttribute, text)
    if err != 0:
        fail(f"could not set the text (AX error {err})")

    # Cursor to the end, as typing would have left it. Cosmetic: a failure
    # here changes nothing about the text that was set.
    try:
        select(units(text), 0)
    except Exception:
        pass

    answer = {"ok": True, "app": resolved, "typed_into": target_name}
    if not empty:
        answer["note"] = "it took no text at a cursor, so the line it held was replaced"
    print(json.dumps(answer))


def report_press(err, resolved, pressed):
    """What a press said, in the one shape every press answers in."""
    if err == AS.kAXErrorCannotComplete:
        # Dispatched, unconfirmed -- the usual reason is that the press
        # worked and opened something modal. Reported as its own state
        # rather than success or failure, because it is neither.
        print(json.dumps({
            "ok": True, "app": resolved, "pressed": pressed, "verified": False,
            "note": "the app did not confirm the press — it may have opened a dialog or menu",
        }))
        return 0
    if err != 0:
        fail(f'"{pressed}" would not accept a press (AX error {err})')
    print(json.dumps({"ok": True, "app": resolved, "pressed": pressed, "verified": True}))
    return 0


def bring_forward(app):
    """Bring an app to the front the way System Events does, by its
    AXFrontmost attribute, and wait until it is there. Whether it got there."""
    if AS.AXUIElementSetAttributeValue(app, AS.kAXFrontmostAttribute, True) != 0:
        return False
    for _ in range(40):
        if attr(app, AS.kAXFrontmostAttribute) is True:
            return True
        time.sleep(0.05)
    return False


def give_back(before):
    """Put the keyboard back with the app that had it, after bringing
    another forward for nothing. Left where it is after a command ran: one
    run in front can open a sheet that waits for the person, and sending its
    app back behind would hide it."""
    if before is not None:
        AS.AXUIElementSetAttributeValue(before, AS.kAXFrontmostAttribute, True)


def menu_item(app, resolved, menu_name, item_name):
    """A menu item's element, found by the titles the step gives, or None
    and why not. The first menu is skipped (do_menu says why)."""
    bar = attr(app, AS.kAXMenuBarAttribute)
    if bar is None:
        return None, f"{resolved} has no menu bar to read"
    tops = attr(bar, AS.kAXChildrenAttribute) or []
    top = next((t for t in tops[1:] if attr(t, AS.kAXTitleAttribute) == menu_name), None)
    if top is None:
        return None, f'{resolved} has no menu called "{menu_name}"'
    menus = attr(top, AS.kAXChildrenAttribute) or []
    items = (attr(menus[0], AS.kAXChildrenAttribute) or []) if menus else []
    item = next((i for i in items if attr(i, AS.kAXTitleAttribute) == item_name), None)
    if item is None:
        return None, f'no "{item_name}" in the {menu_name} menu of {resolved}'
    return item, None


def do_menu(app, resolved, command):
    """Choose a menu command, "File > Save", with its app in front.

    A menu item is an element like a button, and AXPress on it runs the
    command whether or not its app is in front, when the command has
    something to act on there. One for the app itself does (Calculator's
    View > Scientific, File > New). One that acts on the window in front
    (Close, Save, Copy, the Format menu) does not: AppKit finds what it acts
    on through the key window, and an app behind has none. Pressed behind,
    such a command does nothing while AX answers that it was done, and
    nothing read from outside tells the two kinds apart. The item's enabled
    state is what the app last worked out: in a window of a test's own, a
    window command read as on behind after the app had been in front, and
    its press did nothing (DECISIONS.md, "A plan leaves the person's
    keyboard where it is"). So the app is brought to the front first, as the
    AppleScript path always did, and the item is read there. What this adds
    to that path: a command found turned off in front gives the keyboard
    back to the app that had it, since nothing ran.

    The first menu is the Apple menu. It is the system's, the same in every
    app, and where Shut Down and Log Out live, so it is never pressed here,
    for the reason the walk never lists it and menu_items skips it: a step
    copied from that list cannot name it, and one that does is not a menu
    step of this app's.
    """
    parts = [p.strip() for p in command.split(">") if p.strip()]
    if len(parts) != 2:
        fail(f'a menu command looks like "File > Save", not "{command}"')
    menu_name, item_name = parts
    pressed = f"{menu_name} > {item_name}"

    # Looked for before anything moves: a step that names a menu or a
    # command the app does not have costs the person nothing.
    item, why = menu_item(app, resolved, menu_name, item_name)
    if item is None:
        fail(why)

    before = None
    if attr(app, AS.kAXFrontmostAttribute) is not True:
        # Which app has the keyboard, read before anything moves it. Not the
        # system-wide AXFocusedApplication: with an Electron app in front
        # (Enio's own window, where Run was pressed) it answered "cannot
        # complete", and there would be nobody to give the keyboard back to.
        front = NSWorkspace.sharedWorkspace().frontmostApplication()
        before = AS.AXUIElementCreateApplication(front.processIdentifier()) if front is not None else None
        if not bring_forward(app):
            # It may yet come, late: the keyboard goes back either way.
            give_back(before)
            fail(f"{resolved} would not come to the front for {pressed}")

    # Read in front, and for a moment: an app brings its menus up to date
    # once it is there, and may build them afresh.
    for _ in range(20):
        item, why = menu_item(app, resolved, menu_name, item_name)
        if item is not None and attr(item, AS.kAXEnabledAttribute) is not False:
            break
        time.sleep(0.05)
    else:
        give_back(before)
        fail(why or f'"{pressed}" is turned off in {resolved} right now')

    # A command that opens a sheet or a dialog can hold the press inside the
    # app's run loop; a short timeout turns that into an answer.
    AS.AXUIElementSetMessagingTimeout(item, 2.0)
    err = AS.AXUIElementPerformAction(item, AS.kAXPressAction)
    if err not in (0, AS.kAXErrorCannotComplete):
        give_back(before)
    return report_press(err, resolved, pressed)


def enable_manual_accessibility(app):
    """Ask an Electron or Chromium app to build its accessibility tree.

    VSCodium, Slack, Figma, Discord and the rest expose nothing -- no focused
    element, an empty window -- until a client sets AXManualAccessibility
    on the application element; VoiceOver flips the equivalent switch, this
    bridge did not, so a type step into VSCodium's go-to-line box failed with
    "no focused field" while the box sat open on screen. The tree takes a
    moment to appear after the switch, so this waits for the front window
    to grow children, briefly. Native apps report the attribute unsupported
    and lose nothing.
    """
    err = AS.AXUIElementSetAttributeValue(app, "AXManualAccessibility", True)
    if err != 0:
        return
    for _ in range(10):
        _, window = AS.AXUIElementCopyAttributeValue(app, AS.kAXFocusedWindowAttribute, None)
        if window is not None:
            _, kids = AS.AXUIElementCopyAttributeValue(window, AS.kAXChildrenAttribute, None)
            if kids:
                return
        time.sleep(0.25)


def do_locked():
    """Whether anything can be seen or pressed on this screen right now.

    Enio can be asked for something while nobody is at the computer (from a
    phone). A locked screen then looks like a failure of whatever was tried:
    a screenshot of the lock screen read out as the desktop, a click that
    finds no window. This is the fact that tells those apart from a real
    failure, read from the session's own account of itself. It asks nothing
    of any app and needs no permission.

    Locked is the screen locked, or this login not being the one on the
    display (fast user switching), or no session at all.
    """
    try:
        import Quartz
        session = Quartz.CGSessionCopyCurrentDictionary()
    except Exception as err:  # pragma: no cover - reported, never raised
        fail(f"could not read the session: {err}")
    if session is None:
        print(json.dumps({"ok": True, "locked": True}))
        return 0
    locked = bool(session.get("CGSSessionScreenIsLocked", False))
    on_console = bool(session.get("kCGSSessionOnConsoleKey", True))
    print(json.dumps({"ok": True, "locked": locked or not on_console}))
    return 0


# Enio's own hidden screen, by the identity scripts/hidden_screen.py gives
# the display it makes (hidden-screen.test.ts holds the two to each other).
HIDDEN_VENDOR, HIDDEN_PRODUCT = 0x454E, 0x494F


def hidden_screen_rects(Quartz):
    """Where Enio's hidden screen is, in global points, when it is there:
    a window on it is one the person cannot see."""
    try:
        err, ids, count = Quartz.CGGetOnlineDisplayList(32, None, None)
    except Exception:
        return []
    if err != 0:
        return []
    out = []
    for display in list(ids)[:count]:
        if Quartz.CGDisplayVendorNumber(display) == HIDDEN_VENDOR and Quartz.CGDisplayModelNumber(display) == HIDDEN_PRODUCT:
            b = Quartz.CGDisplayBounds(display)
            out.append((b.origin.x, b.origin.y, b.size.width, b.size.height))
    return out


def window_seen(listed, left_out_pids, left_out_names, hidden):
    """The number of the window the person was looking at, from the window
    server's list, front to back: the first ordinary window (layer 0) of
    some size that is not of an app left out, and not on Enio's hidden
    screen, by where its middle is (`hidden` in global points). None when
    there is none."""
    for info in listed:
        if info.get("kCGWindowLayer", 1) != 0:
            continue
        if info.get("kCGWindowOwnerPID") in left_out_pids:
            continue
        if (info.get("kCGWindowOwnerName") or "").casefold() in left_out_names:
            continue
        bounds = info.get("kCGWindowBounds") or {}
        if bounds.get("Width", 0) < 40 or bounds.get("Height", 0) < 40:
            continue
        mx = bounds.get("X", 0) + bounds.get("Width", 0) / 2
        my = bounds.get("Y", 0) + bounds.get("Height", 0) / 2
        if any(x <= mx < x + w and y <= my < y + h for x, y, w, h in hidden):
            continue
        return info.get("kCGWindowNumber")
    return None


def whole_screen_why(listed, left_out_pids, left_out_names, hidden):
    """Why a picture of one window became one of the whole screen, for what
    the model is told: "hidden" when there were windows to take and every
    one was on Enio's hidden screen, "unreadable" otherwise (no window, or
    one macOS would not hand over)."""
    if (
        window_seen(listed, left_out_pids, left_out_names, hidden) is None
        and window_seen(listed, left_out_pids, left_out_names, []) is not None
    ):
        return "hidden"
    return "unreadable"


def do_capture(path, window_mode, leave_out):
    """A screenshot of the main display, or of the frontmost window the
    person can see, with the apps named in leave_out not in it.

    The app left out is Enio's own. It is in front because the person just
    typed into it, and a picture with it in is a picture of the conversation,
    which the model then reads back as what is on the screen. The other way
    to keep it out (hide the app through System Events, capture, show it
    again) needs Automation permission, a wait for the hide to animate, and
    a restore that has to run whatever happens; ScreenCaptureKit leaves an
    app out of the picture and touches nothing on the screen.

    Needs macOS 14 (SCScreenshotManager) and the Screen Recording permission
    `screencapture` already needed. Anything short of a written file is a
    failure the caller answers with its old path, so a Mac without this
    still gets a screenshot.
    """
    try:
        import threading
        import Quartz
        import ScreenCaptureKit as SCK
    except ImportError as err:
        fail(f"ScreenCaptureKit is not installed: {err}")
    if not hasattr(SCK, "SCScreenshotManager"):
        fail("this macOS has no SCScreenshotManager (it needs macOS 14)")

    # First, before anything of ScreenCaptureKit's: asking for the main
    # display is also what opens this process's connection to the window
    # server. A capture made before one is open does not fail, it aborts the
    # process ("Assertion failed: (did_initialize), function CGS_REQUIRE_INIT")
    # with nothing on stdout. Seen in a scratch script that captured a window
    # without asking for a display first.
    main_id = Quartz.CGMainDisplayID()

    def answer(start):
        """Calls an API that answers through a completion handler, and waits.

        The handler runs on a queue of ScreenCaptureKit's own, so no run
        loop is needed here; the wait has a cap so a request macOS never
        answers is a failure and not a hang."""
        done = threading.Event()
        box = {}

        def handler(*args):
            box["args"] = args
            done.set()

        start(handler)
        if not done.wait(10):
            fail("ScreenCaptureKit did not answer")
        return box["args"]

    content, err = answer(
        lambda h: SCK.SCShareableContent.getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler_(
            False, True, h
        )
    )
    if content is None:
        fail(f"could not read what is on screen: {err}")

    wanted = {name.casefold() for name in leave_out if name}
    left_out = [
        app for app in content.applications() if (app.applicationName() or "").casefold() in wanted
    ]
    left_out_pids = {app.processID() for app in left_out}

    filt = None
    whole_screen = False
    why = None
    if window_mode:
        # Front to back, as the window server stacks them. The first ordinary
        # window (layer 0) that is not one of the apps left out is the window
        # the person was looking at before they turned to Enio. Owner and
        # number are readable without Screen Recording; only titles are not.
        # Not one on Enio's hidden screen: the stack is one for every
        # display, and an app a step brought forward there stacks its
        # windows above the person's.
        listed = Quartz.CGWindowListCopyWindowInfo(
            Quartz.kCGWindowListOptionOnScreenOnly | Quartz.kCGWindowListExcludeDesktopElements,
            Quartz.kCGNullWindowID,
        ) or []
        hidden = hidden_screen_rects(Quartz)
        front = window_seen(listed, left_out_pids, wanted, hidden)
        for window in content.windows():
            if front is not None and window.windowID() == front:
                filt = SCK.SCContentFilter.alloc().initWithDesktopIndependentWindow_(window)
                break
        if filt is None:
            whole_screen = True
            why = whole_screen_why(listed, left_out_pids, wanted, hidden)

    if filt is None:
        display = next((d for d in content.displays() if d.displayID() == main_id), None)
        if display is None:
            fail("could not find the main display")
        filt = SCK.SCContentFilter.alloc().initWithDisplay_excludingApplications_exceptingWindows_(
            display, left_out, []
        )

    # In pixels, as `screencapture` writes them: the filter's own rect in
    # points, times its own scale (both macOS 14).
    rect = filt.contentRect()
    scale = filt.pointPixelScale() or 1.0
    config = SCK.SCStreamConfiguration.alloc().init()
    config.setWidth_(max(1, int(round(rect.size.width * scale))))
    config.setHeight_(max(1, int(round(rect.size.height * scale))))
    config.setShowsCursor_(False)

    image, err = answer(
        lambda h: SCK.SCScreenshotManager.captureImageWithFilter_configuration_completionHandler_(filt, config, h)
    )
    if image is None:
        fail(f"the capture failed: {err}")

    encoded = path.encode("utf-8")
    url = Quartz.CFURLCreateFromFileSystemRepresentation(None, encoded, len(encoded), False)
    dest = Quartz.CGImageDestinationCreateWithURL(url, "public.png", 1, None)
    if dest is None:
        fail(f"could not write {path}")
    Quartz.CGImageDestinationAddImage(dest, image, None)
    if not Quartz.CGImageDestinationFinalize(dest):
        fail(f"could not write {path}")

    print(json.dumps({
        "ok": True,
        "path": path,
        "window": bool(window_mode) and not whole_screen,
        **({"why": why} if why else {}),
        "left_out": sorted({app.applicationName() for app in left_out}),
    }))
    return 0


def main(argv):
    if len(argv) >= 2 and argv[1] == "locked":
        return do_locked()
    if len(argv) >= 3 and argv[1] == "capture":
        leave_out = []
        if "--leave-out" in argv:
            leave_out.append(argv[argv.index("--leave-out") + 1])
        return do_capture(argv[2], "--window" in argv, leave_out)
    if len(argv) < 3:
        fail("usage: ax_bridge.py tree|press|menu|settext <app> [value] [--field name]")

    command, app_name = argv[1], argv[2]
    depth = 8
    budget = 400
    if "--depth" in argv:
        depth = int(argv[argv.index("--depth") + 1])
    field = None
    if "--field" in argv:
        field = argv[argv.index("--field") + 1]

    pid, resolved = pid_for(app_name)
    if pid is None:
        fail(f"{app_name} is not running")

    # A wedged app must answer "cannot complete", not hang this process until
    # the caller's 30s timeout kills it with nothing on stdout. Set on the
    # system-wide element, which makes it the default for every element this
    # process talks to. (Technique from Peekaboo; API: AXUIElementSetMessagingTimeout.)
    AS.AXUIElementSetMessagingTimeout(AS.AXUIElementCreateSystemWide(), 5.0)

    app = AS.AXUIElementCreateApplication(pid)
    enable_manual_accessibility(app)

    if command == "settext":
        if len(argv) < 4:
            fail("settext needs the text to type")
        return do_settext(app, resolved, argv[3], field, depth, budget) or 0

    # Before the window: "File > New" is how an app with no window open
    # gets one.
    if command == "menu":
        if len(argv) < 4:
            fail('menu needs a command, like "File > Save"')
        return do_menu(app, resolved, argv[3])

    window = front_window(app)
    if window is None:
        fail(f"{resolved} has no window open")

    if command == "tree":
        rows, truncated = walk(window, depth, budget)
        title = attr(window, AS.kAXTitleAttribute)
        print(json.dumps({
            "ok": True,
            "app": resolved,
            "window": title if isinstance(title, str) and title else None,
            "rows": rows,
            "truncated": truncated,
        }))
        return 0

    if command == "press":
        if len(argv) < 4:
            fail("press needs an element name")
        wanted = argv[3]
        element, why = find(window, wanted, depth, budget, pressable=True)
        if element is None:
            fail(why or f'no control named "{wanted}" in the front window of {resolved}')
        # A press that opens a modal or a menu can block inside the target's
        # run loop; a short per-element timeout turns that into an answer.
        AS.AXUIElementSetMessagingTimeout(element, 2.0)
        return report_press(AS.AXUIElementPerformAction(element, AS.kAXPressAction), resolved, wanted)

    fail(f"unknown command {command}")


if __name__ == "__main__":
    sys.exit(main(sys.argv))
