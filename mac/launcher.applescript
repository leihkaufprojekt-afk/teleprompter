-- Teleprompter: startet den lokalen Server und öffnet die App in einem eigenen
-- Chrome-Fenster (ohne Adressleiste). Beenden im Dock schließt Fenster + Server.
property pingCmd : "curl -s -m 1 http://localhost:8765/api/alive || true"
property profileDir : ""
property misses : 0
property useChrome : false

on run
	set appPath to POSIX path of (path to me)
	set folderPath to do shell script "dirname " & quoted form of appPath
	set profileDir to (POSIX path of (path to home folder)) & "Library/Application Support/Teleprompter/ChromeProfil"
	if (do shell script pingCmd) does not contain "ok" then
		do shell script "cd " & quoted form of folderPath & "; export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:$PATH; nohup python3 server.py > \"$HOME/Library/Logs/teleprompter.log\" 2>&1 < /dev/null &"
		repeat 40 times
			delay 0.25
			if (do shell script pingCmd) contains "ok" then exit repeat
		end repeat
	end if
	set misses to 0
	set useChrome to (do shell script "test -d '/Applications/Google Chrome.app' && echo yes || echo no") is "yes"
	openWindow()
end run

on openWindow()
	if useChrome then
		do shell script "mkdir -p " & quoted form of profileDir & "; open -na 'Google Chrome' --args --user-data-dir=" & quoted form of profileDir & " --app=http://localhost:8765/ --no-first-run --no-default-browser-check --window-size=1280,860"
	else
		open location "http://localhost:8765/"
	end if
end openWindow

-- Klick aufs Dock-Icon, während die App läuft: Fenster wieder nach vorne holen
on reopen
	if useChrome then
		set running to (do shell script "pgrep -f -- " & quoted form of ("--user-data-dir=" & profileDir) & " > /dev/null && echo yes || echo no") is "yes"
		if not running then openWindow()
	else
		openWindow()
	end if
end reopen

-- Alle 3 Sekunden prüfen, ob der Teleprompter noch offen ist
on idle
	if (do shell script pingCmd) contains "ok" then
		set misses to 0
	else
		set misses to misses + 1
		if misses ≥ 2 then quit
	end if
	return 3
end idle

on quit
	try
		do shell script "curl -s -m 1 -X POST http://localhost:8765/api/quit > /dev/null || true"
	end try
	-- nur das eigene Teleprompter-Chrome-Fenster schließen, nie dein normales Chrome
	if profileDir is not "" then
		try
			do shell script "pkill -f -- " & quoted form of ("--user-data-dir=" & profileDir) & " || true"
		end try
	end if
	continue quit
end quit
