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
# wall is underneath, never navigated away; reading windows left open for 20
# minutes are closed by the watchdog. Alt-F4 really closes the wall —
# the watchdog brings it back within 2 minutes unless paused, and the icon
# brings it back at once. (Firefox has no app mode, so it keeps --kiosk.)
#
# Settings live in ~/.config/worldmonitor/kiosk.conf (written by
# setup-kiosk.sh, which leaves lines it does not own alone):
#   KIOSK_BROWSER=brave|firefox
#   KIOSK_URL='http://localhost:3000/?...'   optional; forces that view on
#                                            every launch (see below)
#   KIOSK_HOURS=06:00-19:00  KIOSK_DAYS=1-5  screen-on schedule (see below)
CONF="$HOME/.config/worldmonitor/kiosk.conf"
PAUSE="$HOME/.config/worldmonitor/kiosk.paused"
PROFILE_BRAVE="$HOME/.wm-kiosk-brave"
PROFILE_FIREFOX="$HOME/.wm-kiosk-profile"
CHECK_EVERY="${KIOSK_CHECK_EVERY:-120}"   # seconds
READER_MAX_AGE="${KIOSK_READER_MAX_AGE:-1200}"   # close reading windows after 20 min
# Display schedule (burn-in and power): the screen stays on during office
# hours and is switched off outside them. A mouse move or key press wakes it;
# it goes back off after KIOSK_IDLE_OFF seconds of no input. KIOSK_DAYS is a
# list of ISO weekdays (1=Mon … 7=Sun) and ranges, e.g. 1-5 or 1-5,7.
# KIOSK_HOURS=always keeps the screen on around the clock. X11 only.
KIOSK_HOURS="06:00-19:00"
KIOSK_DAYS="1-5"
KIOSK_IDLE_OFF=600

# Default: the bare dashboard address, so the wall comes up the way it was
# last left. World Monitor saves layer and time-window choices in the browser
# profile, but a ?layers=… URL overrides them for that load without saving —
# so a pinned URL would undo every change made on the wall at each reboot.
# Set the view once on the wall instead (e.g. 7d so USNI's weekly carrier
# positions show, and the Military layer). To force a fixed view on every
# launch anyway, set KIOSK_URL='…' in kiosk.conf.
KIOSK_URL='http://localhost:3000/'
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

# Reading windows (news stories opened from the wall) are closed once they
# have been open READER_MAX_AGE seconds, so the wall doesn't end up buried.
# Only windows that belong to the kiosk's own Brave profile are touched —
# never the wall itself, the OpenClaw chat, or any other app. Needs wmctrl on
# X11; elsewhere this does nothing. Closing is a normal window close.
declare -A FIRST_SEEN
close_stale_readers() {
  [ "$KIOSK_BROWSER" = brave ] && [ -n "${DISPLAY:-}" ] || return 0
  command -v wmctrl >/dev/null 2>&1 || return 0
  local now id pid title seen=" "
  now=$(date +%s)
  while read -r id _ pid _ title; do
    case "$title" in *"World Monitor"*|*OpenClaw*) continue ;; esac
    [ -r "/proc/$pid/cmdline" ] || continue
    tr '\0' ' ' < "/proc/$pid/cmdline" | grep -qF -- "--user-data-dir=$PROFILE_BRAVE" || continue
    seen+="$id "
    [ -n "${FIRST_SEEN[$id]:-}" ] || FIRST_SEEN[$id]=$now
    if [ $((now - FIRST_SEEN[$id])) -ge "$READER_MAX_AGE" ]; then
      wmctrl -i -c "$id"
      unset "FIRST_SEEN[$id]"
    fi
  done < <(wmctrl -lp 2>/dev/null)
  for id in "${!FIRST_SEEN[@]}"; do   # forget windows that are gone
    [[ "$seen" == *" $id "* ]] || unset "FIRST_SEEN[$id]"
  done
}

in_office_hours() {
  [ "$KIOSK_HOURS" = always ] && return 0
  local day now start end part lo hi ok=1
  day=$(date +%u)
  for part in ${KIOSK_DAYS//,/ }; do
    lo=${part%-*}; hi=${part#*-}
    [ "$day" -ge "$lo" ] && [ "$day" -le "$hi" ] && ok=0
  done
  [ "$ok" = 0 ] || return 1
  now=$((10#$(date +%H%M)))
  start=$((10#$(echo "${KIOSK_HOURS%-*}" | tr -d :)))
  end=$((10#$(echo "${KIOSK_HOURS#*-}" | tr -d :)))
  [ "$now" -ge "$start" ] && [ "$now" -lt "$end" ]
}

# Applied on every watchdog pass; the forced on/off happens only when the
# schedule flips, so a touch outside hours keeps the screen awake until the
# idle timer runs out.
DISPLAY_STATE=""
apply_display_schedule() {
  [ -n "${DISPLAY:-}" ] && command -v xset >/dev/null 2>&1 || return 0
  if in_office_hours; then
    xset s off s noblank -dpms 2>/dev/null
    [ "$DISPLAY_STATE" = on ] || { xset dpms force on 2>/dev/null; DISPLAY_STATE=on; }
  else
    xset s off +dpms dpms "$KIOSK_IDLE_OFF" "$KIOSK_IDLE_OFF" "$KIOSK_IDLE_OFF" 2>/dev/null
    [ "$DISPLAY_STATE" = off ] || { xset dpms force off 2>/dev/null; DISPLAY_STATE=off; }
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

# Keep the screen on while the stack comes up; the schedule takes over below.
[ -n "${DISPLAY:-}" ] && command -v xset >/dev/null 2>&1 && xset s off -dpms s noblank 2>/dev/null

until curl -fs -o /dev/null http://127.0.0.1:3000/; do sleep 3; done   # quiet: no log line per try
sleep 5   # let the first panels populate before the screen lights up
rm -f "$PAUSE"   # a fresh login always starts the wall
open_wall
apply_display_schedule
while true; do
  sleep "$CHECK_EVERY"
  apply_display_schedule
  [ -f "$PAUSE" ] && continue
  wall_is_open || open_wall
  close_stale_readers
done
