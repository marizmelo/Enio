on pad(n)
	return text -2 thru -1 of ("0" & n)
end pad
on stamp(d)
	return ((year of d) as text) & "-" & my pad((month of d) as integer) & "-" & my pad(day of d) & " " & my pad(hours of d) & ":" & my pad(minutes of d)
end stamp
on rows(theNames, theDues, theAlerts)
	set out to {}
	set dated to ((count of theDues) = (count of theNames)) and ((count of theAlerts) = (count of theNames))
	repeat with i from 1 to (count of theNames)
		if dated then
			set d to item i of theDues
			if d is missing value then set d to item i of theAlerts
			if d is missing value then
				set end of out to "-" & tab & (item i of theNames)
			else
				set end of out to (my stamp(d)) & tab & (item i of theNames)
			end if
		else
			set end of out to "?" & tab & (item i of theNames)
		end if
	end repeat
	set AppleScript's text item delimiters to linefeed
	set joined to out as text
	set AppleScript's text item delimiters to ""
	return joined
end rows
set theDues to {}
set theAlerts to {}
tell application "Reminders"
	set theNames to name of (reminders whose completed is false)
	try
		set theDues to due date of (reminders whose completed is false)
		set theAlerts to remind me date of (reminders whose completed is false)
	end try
end tell
return my rows(theNames, theDues, theAlerts)
