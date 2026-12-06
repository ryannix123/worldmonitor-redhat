#!/bin/bash
# World Monitor wall launcher. Started by desktop autostart at login; also run
# from the "World Monitor" menu / desktop icon.
#
#   kiosk.sh            watchdog (autostart): open the wall, then every 2 min
#                       reopen it if it was closed
#   kiosk.sh --open     open the wall now (menu / desktop icon) and exit
#   kiosk.sh --pause    stop the watchdog reopening it (maintenance)
#   kiosk.sh --resume   undo --pause and open the wall
#
# Brave runs in APP MODE: the dashboard fills the screen with no address bar,
# tabs or menus, but it is still an ordinary window. A news story opens in a
# separate, normal Brave window on top (tabs, back button); close it and the
# wall is underneath, never navigated away. Alt-F4 really closes the wall —
# the watchdog brings it back within 2 minutes unless paused, and the icon
# brings it back at once. (Firefox has no app mode, so it keeps --kiosk.)
#
# Settings live in ~/.config/worldmonitor/kiosk.conf (written by
# setup-kiosk.sh, which leaves lines it does not own alone):
#   KIOSK_BROWSER=brave|firefox
#   KIOSK_URL='http://localhost:3000/?...'   optional; overrides the default
# The dashboard also remembers view changes made on the wall (time window,
# layers) in its own profile, and those win over the URL after the first run.
CONF="$HOME/.config/worldmonitor/kiosk.conf"
PAUSE="$HOME/.config/worldmonitor/kiosk.paused"
PROFILE_BRAVE="$HOME/.wm-kiosk-brave"
PROFILE_FIREFOX="$HOME/.wm-kiosk-profile"
CHECK_EVERY="${KIOSK_CHECK_EVERY:-120}"   # seconds

# Default view: global map, 7-day window (USNI fleet positions are weekly, so
# a 24h window hides every carrier strike group), the "crisis desk" layers
# plus military activity.
KIOSK_URL='http://localhost:3000/?lat=20.0000&lon=0.0000&zoom=1.50&view=global&timeRange=7d&layers=conflicts%2Cbases%2Chotspots%2Cmilitary%2Csanctions%2Cweather%2Coutages'
KIOSK_BROWSER=firefox
# shellcheck disable=SC1090
[ -f "$CONF" ] && . "$CONF"

# OpenClaw chat ("ask the wall"), only when OPENCLAW_UI=1 in openclaw.env:
# opened once beside the wall as a normal window. The gateway token is read
# from the env file so it never sits in this script.
OC_ENV="$HOME/.config/worldmonitor/openclaw.env"
CHAT_URL=""
if [ -f "$OC_ENV" ] && grep -qE '^OPENCLAW_UI=1' "$OC_ENV"; then
  TOKEN="$(grep -E '^OPENCLAW_GATEWAY_TOKEN=' "$OC_ENV" | head -1 | cut -d= -f2-)"
  [ -n "$TOKEN" ] && CHAT_URL="http://localhost:18789/?token=$TOKEN"
fi

# rpm install (brave-browser) or Flatpak. An array, not a function: setsid
# needs a real command.
if command -v brave-browser >/dev/null 2>&1; then BRAVE=(brave-browser)
else BRAVE=(flatpak run com.brave.Browser); fi

# Chromium flags: own profile; no first-run/onboarding, no "restore pages?"
# bubble after a power cut, no keyring prompt for the throwaway profile.
BRAVE_FLAGS=(--user-data-dir="$PROFILE_BRAVE" --no-first-run --no-default-browser-check
             --noerrdialogs --hide-crash-restore-bubble --disable-session-crashed-bubble
             --password-store=basic)

open_wall() {
  case "$KIOSK_BROWSER" in
    brave)
      # Detached: if Brave is already running (say, a news window is still
      # open) this call just hands the new window to it and returns.
      setsid "${BRAVE[@]}" "${BRAVE_FLAGS[@]}" --app="$KIOSK_URL" --start-fullscreen >/dev/null 2>&1 &
      if [ -n "$CHAT_URL" ]; then
        sleep 3; setsid "${BRAVE[@]}" "${BRAVE_FLAGS[@]}" --new-window "$CHAT_URL" >/dev/null 2>&1 &
      fi ;;
    *)
      # shellcheck disable=SC2086
      setsid firefox --kiosk --no-remote --profile "$PROFILE_FIREFOX" "$KIOSK_URL" $CHAT_URL >/dev/null 2>&1 & ;;
  esac
}

# Is the wall itself up? On X11 (Cinnamon) look for its window: the dashboard's
# title always ends in "World Monitor", news windows do not — so the wall is
# reopened even while a news window keeps Brave running. Without wmctrl (or on
# Wayland, where it cannot see every window) fall back to "is the kiosk
# browser running at all".
wall_is_open() {
  if [ -n "${DISPLAY:-}" ] && command -v wmctrl >/dev/null 2>&1 && wmctrl -l >/dev/null 2>&1; then
    wmctrl -l | grep -q "World Monitor"
  elif [ "$KIOSK_BROWSER" = brave ]; then
    pgrep -f -- "--user-data-dir=$PROFILE_BRAVE" >/dev/null
  else
    pgrep -f -- "--profile $PROFILE_FIREFOX" >/dev/null
  fi
}

case "${1:-}" in
  --open)   wall_is_open || open_wall; exit 0 ;;
  --pause)  touch "$PAUSE"; echo "Wall paused: it will not reopen until 'kiosk.sh --resume' or the World Monitor icon."; exit 0 ;;
  --resume) rm -f "$PAUSE"; wall_is_open || open_wall; exit 0 ;;
  "") ;;
  *) echo "usage: kiosk.sh [--open|--pause|--resume]"; exit 2 ;;
esac

# Watchdog (autostart). One copy per session.
exec 9>"${XDG_RUNTIME_DIR:-/tmp}/wm-kiosk.lock"
flock -n 9 || exit 0

# X11 (Cinnamon): turn off the X server's own screensaver and DPMS blanking,
# which sit underneath the desktop's settings.
[ -n "${DISPLAY:-}" ] && command -v xset >/dev/null 2>&1 && xset s off -dpms s noblank 2>/dev/null

until curl -fs -o /dev/null http://127.0.0.1:3000/; do sleep 3; done   # quiet: no log line per try
sleep 5   # let the first panels populate before the screen lights up
rm -f "$PAUSE"   # a fresh login always starts the wall
open_wall
while true; do
  sleep "$CHECK_EVERY"
  [ -f "$PAUSE" ] && continue
  wall_is_open || open_wall
done
