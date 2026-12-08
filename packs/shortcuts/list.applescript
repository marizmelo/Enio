tell application "Shortcuts Events"
	set theNames to name of every shortcut
end tell
set AppleScript's text item delimiters to linefeed
set joined to theNames as text
set AppleScript's text item delimiters to ""
return joined
