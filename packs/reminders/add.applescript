tell application "Reminders"
	{{#list}}tell list {{list}} to {{/list}}make new reminder with properties {name:{{title}}{{#date.allday}}, allday due date:{{date}}{{/date.allday}}{{#date.timed}}, remind me date:{{date}}{{/date.timed}}}
end tell
