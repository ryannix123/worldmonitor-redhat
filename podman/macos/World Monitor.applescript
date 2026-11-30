-- World Monitor for macOS: a one-click launcher for the Podman version of
-- github.com/ryannix123/worldmonitor-redhat.
--
-- build-app.sh compiles this file into "World Monitor.app" and stores the path
-- of the repo's podman/ folder inside the bundle. This script only shows
-- dialogs and progress; all the Podman work is in launcher.sh beside it, which
-- the app runs from the repo on every launch, so most fixes arrive with a
-- `git pull` and need no rebuild.
--
-- Not running:  start Podman if needed -> ask for the OpenRouter key the first
--               time -> start the containers -> open the dashboard.
-- Running:      Open / Update / Stop.

property appTitle : "World Monitor"
property appURL : "http://localhost:3000"

global launcher

on run
	try
		set launcher to my findLauncher()
		if my L("status") is "running" then
			my showRunningMenu()
		else
			my startWorldMonitor()
		end if
	on error errMsg number errNum
		if errNum is -128 then return -- Cancel, or Stop in the progress window
		my showError(errMsg)
	end try
end run

-- ---------------------------------------------------------------------------
-- Plumbing

on findLauncher()
	set appPath to POSIX path of (path to me)
	try
		set podmanDir to do shell script "p=" & quoted form of appPath & "; cat \"${p%/}/Contents/Resources/podman-dir\""
		set f to podmanDir & "/macos/launcher.sh"
		do shell script "test -f " & quoted form of f
	on error
		error "This app can't find the World Monitor folder it was built from." & return & return & "If you moved or re-downloaded the folder, run podman/macos/build-app.sh again from its new location."
	end try
	return f
end findLauncher

on L(cmd)
	with timeout of 7200 seconds
		return do shell script "/bin/bash " & quoted form of launcher & " " & cmd
	end timeout
end L

on showError(msg)
	set b to button returned of (display dialog "Something went wrong." & return & return & msg buttons {"Show Log", "OK"} default button "OK" with title appTitle with icon stop)
	if b is "Show Log" then
		try
			my L("log")
		end try
	end if
end showError

-- ---------------------------------------------------------------------------
-- Steps

on ensureEngine()
	set progress additional description to "Starting Podman (the very first time, this sets it up and takes a few minutes)..."
	try
		my L("engine")
	on error errMsg number errNum
		if errNum is 10 then
			display dialog "World Monitor runs on Podman, which isn't installed on this Mac yet." & return & return & "Install Podman Desktop (free), open it once and finish its setup, then launch World Monitor again." buttons {"Cancel", "Get Podman Desktop"} default button 2 cancel button 1 with title appTitle with icon caution
			open location "https://podman-desktop.io/downloads"
			error number -128
		else if errNum is 11 then
			display dialog "Podman is installed, but it can't run multi-container apps yet." & return & return & "Open Podman Desktop and set up Compose (Settings > Resources > Compose), then launch World Monitor again." & return & return & "Or, in Terminal:  brew install podman-compose" buttons {"OK"} default button 1 with title appTitle with icon caution
			error number -128
		else
			error errMsg number errNum
		end if
	end try
end ensureEngine

on ensureKey()
	if my L("haskey") is "yes" then return
	set k to ""
	repeat while k is ""
		set dlg to display dialog "Welcome to World Monitor." & return & return & "Paste your OpenRouter API key. It powers the AI briefs and is saved only on this Mac." & return & return & "No key yet? Click Get a Key, create one, then paste it here." default answer "" with hidden answer buttons {"Cancel", "Get a Key", "Continue"} default button "Continue" cancel button "Cancel" with title appTitle with icon note
		if button returned of dlg is "Get a Key" then
			open location "https://openrouter.ai/keys"
		else
			set k to text returned of dlg
		end if
	end repeat
	set progress additional description to "Saving your key..."
	do shell script "OPENROUTER_API_KEY=" & quoted form of k & " /bin/bash " & quoted form of launcher & " setup"
end ensureKey

on waitAndOpen()
	set progress additional description to "Waiting for the dashboard..."
	try
		my L("wait")
	on error errMsg number errNum
		if errNum is 12 then error "The containers started, but the dashboard didn't answer within three minutes. Try again in a minute; if it keeps happening, the log has the details."
		error errMsg number errNum
	end try
	open location appURL
end waitAndOpen

-- ---------------------------------------------------------------------------
-- Flows

on startWorldMonitor()
	set progress total steps to 4
	set progress completed steps to 0
	set progress description to "Starting World Monitor"
	my ensureEngine()
	set progress completed steps to 1
	my ensureKey()
	set progress completed steps to 2
	set progress additional description to "Starting the containers. The first time, this downloads about 1.5 GB..."
	my L("start")
	set progress completed steps to 3
	my waitAndOpen()
	set progress completed steps to 4
	display notification "Panels fill in over the next 15-20 minutes." with title "World Monitor is running"
end startWorldMonitor

on showRunningMenu()
	set b to button returned of (display dialog "World Monitor is running." & return & return & "Update downloads the latest nightly build and restarts it, which takes a few minutes." buttons {"Stop", "Update", "Open"} default button "Open" with title appTitle with icon note)
	if b is "Open" then
		open location appURL
	else if b is "Update" then
		set progress total steps to 2
		set progress completed steps to 0
		set progress description to "Updating World Monitor"
		set progress additional description to "Downloading the latest build..."
		my L("update")
		set progress completed steps to 1
		my waitAndOpen()
		set progress completed steps to 2
		display notification "Now running the latest nightly build." with title "World Monitor updated"
	else
		set progress total steps to 1
		set progress completed steps to 0
		set progress description to "Stopping World Monitor"
		set progress additional description to "Stopping the containers. Your data is kept."
		my L("stop")
		set progress completed steps to 1
		if my L("others") is "0" then
			set b2 to button returned of (display dialog "World Monitor is stopped. Your data is kept." & return & return & "Also shut down Podman to free up memory and battery?" buttons {"Leave Podman Running", "Shut Down Podman"} default button 2 with title appTitle with icon note)
			if b2 is "Shut Down Podman" then
				set progress additional description to "Shutting down Podman..."
				my L("machine-stop")
			end if
		else
			display notification "Your data is kept." with title "World Monitor stopped"
		end if
	end if
end showRunningMenu
