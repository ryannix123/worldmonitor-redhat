#!/bin/bash
# =============================================================================
# Optional: turn the appliance into a wall display (Fedora, GNOME or Cinnamon)
# =============================================================================
# Run as root AFTER install.sh:   sudo ./kiosk/setup-kiosk.sh
#   (stack under another user:    sudo WM_USER=sadmin ./kiosk/setup-kiosk.sh)
#   (pick the browser:            KIOSK_BROWSER=brave|firefox; default: Brave
#                                 if it is installed, otherwise Firefox)
#
#   * the display manager auto-logs-in that user at boot (GDM for GNOME,
#     LightDM for Cinnamon; KIOSK_DESKTOP=gnome|cinnamon overrides the detection)
#   * the dashboard opens full-screen in Brave APP MODE (no browser UI; news
#     stories open in a separate normal window), watched every 2 min and
#     reopened if closed; news windows left open 20 min are closed; the
#     "World Monitor" menu/desktop icon reopens the wall at once.
#     Firefox, which has no app mode, uses kiosk mode instead.
#   * screen blanking, lock, and sleep are disabled
#   * Firefox first-run pages, telemetry, and update nags are disabled by policy
#
# Requires a desktop session (GNOME or Cinnamon). On Fedora Server, install one
# first: dnf group install -y "Workstation" && systemctl set-default graphical.
# =============================================================================
set -euo pipefail
WM_USER="${WM_USER:-wm}"
WM_HOME="$(getent passwd "$WM_USER" | cut -d: -f6)"
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
[ -n "$WM_HOME" ] || { echo "user $WM_USER not found — run install.sh first"; exit 1; }
# Desktop: KIOSK_DESKTOP=gnome|cinnamon, default Cinnamon when its X11 session
# is installed (else GNOME). Cinnamon's mature session is X11, which recent GDM
# releases no longer start (autologin into "cinnamon" under GDM logs
# straight back out), so Cinnamon gets LightDM as the display manager.
if [ -z "${KIOSK_DESKTOP:-}" ]; then
  if [ -f /usr/share/xsessions/cinnamon.desktop ]; then KIOSK_DESKTOP=cinnamon; else KIOSK_DESKTOP=gnome; fi
fi
case "$KIOSK_DESKTOP" in
  gnome)    [ -d /etc/gdm ] || { echo "GDM not found — GNOME kiosk needs Fedora Workstation"; exit 1; } ;;
  cinnamon) [ -f /usr/share/xsessions/cinnamon.desktop ] || { echo "Cinnamon session not installed"; exit 1; }
            rpm -q lightdm >/dev/null 2>&1 || dnf install -y -q lightdm lightdm-gtk >/dev/null ;;
  *) echo "KIOSK_DESKTOP must be gnome or cinnamon"; exit 1 ;;
esac

if [ -z "${KIOSK_BROWSER:-}" ]; then
  if command -v brave-browser >/dev/null 2>&1 || flatpak info com.brave.Browser >/dev/null 2>&1; then
    KIOSK_BROWSER=brave
  else
    KIOSK_BROWSER=firefox
  fi
fi
case "$KIOSK_BROWSER" in
  brave)
    command -v brave-browser >/dev/null 2>&1 || flatpak info com.brave.Browser >/dev/null 2>&1 \
      || { echo "KIOSK_BROWSER=brave but Brave is not installed"; exit 1; } ;;
  firefox) dnf install -y -q firefox >/dev/null ;;
  *) echo "KIOSK_BROWSER must be brave or firefox"; exit 1 ;;
esac
echo "Kiosk browser: $KIOSK_BROWSER (user $WM_USER)"

# --- autologin ------------------------------------------------------------------
if [ "$KIOSK_DESKTOP" = cinnamon ]; then
  install -d -m 755 /etc/lightdm/lightdm.conf.d
  cat > /etc/lightdm/lightdm.conf.d/50-worldmonitor-kiosk.conf <<CONF
[Seat:*]
autologin-user=$WM_USER
autologin-user-timeout=0
autologin-session=cinnamon
user-session=cinnamon
CONF
  # LightDM's autologin PAM stack admits members of the autologin group.
  groupadd -rf autologin
  gpasswd -a "$WM_USER" autologin >/dev/null
  # Make LightDM the display manager (replaces the display-manager alias).
  systemctl disable gdm.service >/dev/null 2>&1 || true
  systemctl enable -f lightdm.service >/dev/null
else
python3 - "$WM_USER" <<'PY'
import configparser, sys, pathlib
p = pathlib.Path('/etc/gdm/custom.conf'); c = configparser.ConfigParser(); c.optionxform = str
if p.exists(): c.read(p)
if not c.has_section('daemon'): c.add_section('daemon')
c['daemon']['AutomaticLoginEnable'] = 'True'
c['daemon']['AutomaticLogin'] = sys.argv[1]
c['daemon']['InitialSetupEnable'] = 'False'
with p.open('w') as f: c.write(f)
PY
fi

# --- Firefox policies: no first-run page, no telemetry, no update prompts -------
install -d -m 755 /etc/firefox/policies
cat > /etc/firefox/policies/policies.json <<'JSON'
{ "policies": {
    "OverrideFirstRunPage": "", "OverridePostUpdatePage": "",
    "DisableTelemetry": true, "DontCheckDefaultBrowser": true,
    "DisableAppUpdate": true, "NoDefaultBookmarks": true,
    "DisableFirefoxStudies": true, "PromptForDownloadLocation": false
} }
JSON

# --- kiosk launcher -----------------------------------------------------------
CFG="$WM_HOME/.config/worldmonitor"
install -d -o "$WM_USER" -g "$WM_USER" -m 700 "$CFG" "$WM_HOME/.config/autostart"
install -o "$WM_USER" -g "$WM_USER" -m 755 "$(dirname "$0")/kiosk.sh" "$CFG/kiosk.sh"
# kiosk.conf: set KIOSK_BROWSER, keep anything else (e.g. a KIOSK_URL override).
touch "$CFG/kiosk.conf"
sed -i '/^KIOSK_BROWSER=/d' "$CFG/kiosk.conf"
echo "KIOSK_BROWSER=$KIOSK_BROWSER" >> "$CFG/kiosk.conf"
chown "$WM_USER:$WM_USER" "$CFG/kiosk.conf"; chmod 644 "$CFG/kiosk.conf"
# wmctrl lets the watchdog tell the wall window from a news window (X11).
dnf install -y -q wmctrl >/dev/null 2>&1 || echo "note: wmctrl not installed; the watchdog falls back to a process check"
cat > "$WM_HOME/.config/autostart/worldmonitor-kiosk.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=World Monitor kiosk
Exec=$CFG/kiosk.sh
X-GNOME-Autostart-enabled=true
DESK
chown "$WM_USER:$WM_USER" "$WM_HOME/.config/autostart/worldmonitor-kiosk.desktop"

# "World Monitor" in the applications menu and on the desktop: reopens the
# wall at once (and lifts a --pause).
install -d -o "$WM_USER" -g "$WM_USER" -m 755 "$WM_HOME/.local/share/applications" "$WM_HOME/Desktop"
for d in "$WM_HOME/.local/share/applications" "$WM_HOME/Desktop"; do
  cat > "$d/worldmonitor-wall.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=World Monitor
Comment=Open the World Monitor wall
Exec=$CFG/kiosk.sh --resume
Icon=applications-internet
Terminal=false
Categories=Network;
DESK
  chown "$WM_USER:$WM_USER" "$d/worldmonitor-wall.desktop"; chmod 755 "$d/worldmonitor-wall.desktop"
done

# --- desktop background ----------------------------------------------------------
# Seen whenever the wall is closed. KIOSK_WALLPAPER=/path/to/image overrides
# the kit's original Purdue NROTC emblem (kiosk/wallpaper/; generator and SVG
# source alongside it); KIOSK_WALLPAPER=none leaves the background alone.
WP_SRC="${KIOSK_WALLPAPER:-$(dirname "$0")/wallpaper/purdue-nrotc.png}"
WP_URI=""
if [ "$WP_SRC" != none ] && [ -f "$WP_SRC" ]; then
  install -d -m 755 /usr/share/backgrounds/worldmonitor
  install -m 644 "$WP_SRC" "/usr/share/backgrounds/worldmonitor/wall.${WP_SRC##*.}"
  WP_URI="file:///usr/share/backgrounds/worldmonitor/wall.${WP_SRC##*.}"
fi

# --- never blank, never lock, never sleep (the display schedule in kiosk.sh
# turns the screen off outside office hours instead) ------------------------------
# Both desktops' keys are set; a key this box does not have is skipped. The
# throwaway session bus is chatty on exit, hence 2>/dev/null.
runuser -u "$WM_USER" -- env WP="$WP_URI" dbus-run-session -- sh -c '
  gs() { gsettings writable "$1" "$2" >/dev/null 2>&1 && gsettings set "$@"; true; }
  gs org.gnome.desktop.session idle-delay 0
  gs org.gnome.desktop.screensaver lock-enabled false
  gs org.gnome.desktop.screensaver idle-activation-enabled false
  gs org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type "nothing"
  gs org.gnome.settings-daemon.plugins.power power-button-action "nothing"
  gs org.cinnamon.desktop.session idle-delay 0
  gs org.cinnamon.desktop.screensaver lock-enabled false
  gs org.cinnamon.settings-daemon.plugins.power sleep-display-ac 0
  gs org.cinnamon.settings-daemon.plugins.power sleep-inactive-ac-timeout 0
  gs org.cinnamon.settings-daemon.plugins.power lock-on-suspend false
  if [ -n "$WP" ]; then
    gs org.cinnamon.desktop.background picture-uri "$WP"
    gs org.cinnamon.desktop.background picture-options zoom
    gs org.gnome.desktop.background picture-uri "$WP"
    gs org.gnome.desktop.background picture-uri-dark "$WP"
    gs org.gnome.desktop.background picture-options zoom
  fi
' 2>/dev/null
systemctl set-default graphical.target >/dev/null
echo
echo "Kiosk: $KIOSK_DESKTOP desktop, $KIOSK_BROWSER browser, autologin as $WM_USER"
echo "Kiosk configured. Reboot to start it:  sudo systemctl reboot"
echo "Maintenance: $CFG/kiosk.sh --pause  (then Alt-F4);  --resume or the icon to bring it back"
echo "Default view override (optional):     KIOSK_URL='...' in $CFG/kiosk.conf"
echo "Screen on (office hours):             KIOSK_HOURS=06:00-19:00 KIOSK_DAYS=1-5 in $CFG/kiosk.conf"
