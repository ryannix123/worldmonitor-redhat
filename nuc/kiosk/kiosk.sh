#!/bin/bash
# Launched by GNOME autostart for the kiosk user. Waits for the local stack to
# answer, then opens the browser full-screen in kiosk mode. If it ever exits
# (crash, someone hits Alt-F4), it relaunches after 5s.
#
# Browser: KIOSK_BROWSER in ~/.config/worldmonitor/kiosk.conf (brave or
# firefox), written by setup-kiosk.sh. Either way it runs from its own profile
# directory, so the kiosk never touches the user's everyday browser profile.
#
# Pinned layout: global map, 7-day window (USNI fleet positions are weekly, so
# a 24h window hides every carrier strike group), the "crisis desk" layers
# plus military activity. Edit the
# URL to change what the wall shows — build one in a normal browser, copy the
# address bar, paste it here.
KIOSK_URL='http://localhost:3000/?lat=20.0000&lon=0.0000&zoom=1.50&view=global&timeRange=7d&layers=conflicts%2Cbases%2Chotspots%2Cmilitary%2Csanctions%2Cweather%2Coutages'

# Second tab: the OpenClaw chat ("ask the wall"), only when OPENCLAW_UI=1 in
# openclaw.env. Ctrl-Tab switches between the wall and the chat. The gateway
# token is read from the env file so it never sits in this script.
OC_ENV="$HOME/.config/worldmonitor/openclaw.env"
CHAT_URL=""
if [ -f "$OC_ENV" ] && grep -qE '^OPENCLAW_UI=1' "$OC_ENV"; then
  TOKEN="$(grep -E '^OPENCLAW_GATEWAY_TOKEN=' "$OC_ENV" | head -1 | cut -d= -f2-)"
  [ -n "$TOKEN" ] && CHAT_URL="http://localhost:18789/?token=$TOKEN"
fi

KIOSK_BROWSER=firefox
[ -f "$HOME/.config/worldmonitor/kiosk.conf" ] && . "$HOME/.config/worldmonitor/kiosk.conf"

launch() {
  case "$KIOSK_BROWSER" in
    brave)
      # Chromium flags: no first-run/onboarding, no "restore pages?" bubble
      # after a power cut, no keyring prompt for the throwaway profile.
      set -- --kiosk --user-data-dir="$HOME/.wm-kiosk-brave" --no-first-run \
             --no-default-browser-check --noerrdialogs --hide-crash-restore-bubble \
             --disable-session-crashed-bubble --password-store=basic "$@"
      if command -v brave-browser >/dev/null 2>&1; then brave-browser "$@"
      else flatpak run com.brave.Browser "$@"; fi ;;
    *)
      firefox --kiosk --no-remote --profile "$HOME/.wm-kiosk-profile" "$@" ;;
  esac
}

# X11 (Cinnamon): turn off the X server's own screensaver and DPMS blanking,
# which sit underneath the desktop's settings.
[ -n "${DISPLAY:-}" ] && command -v xset >/dev/null 2>&1 && xset s off -dpms s noblank 2>/dev/null

until curl -fs -o /dev/null http://127.0.0.1:3000/; do sleep 3; done   # quiet: no log line per try
sleep 5   # let the first panels populate before the screen lights up
while true; do
  # shellcheck disable=SC2086
  launch "$KIOSK_URL" $CHAT_URL
  sleep 5
done
