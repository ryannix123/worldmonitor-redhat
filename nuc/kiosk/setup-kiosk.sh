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
#   * the browser opens full-screen in kiosk mode on the dashboard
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
echo "KIOSK_BROWSER=$KIOSK_BROWSER" > "$CFG/kiosk.conf"
chown "$WM_USER:$WM_USER" "$CFG/kiosk.conf"
cat > "$WM_HOME/.config/autostart/worldmonitor-kiosk.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=World Monitor kiosk
Exec=$CFG/kiosk.sh
X-GNOME-Autostart-enabled=true
DESK
chown "$WM_USER:$WM_USER" "$WM_HOME/.config/autostart/worldmonitor-kiosk.desktop"

# --- never blank, never lock, never sleep --------------------------------------
# Both desktops' keys are set; a key this box does not have is skipped.
runuser -u "$WM_USER" -- dbus-run-session -- sh -c '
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
'
systemctl set-default graphical.target >/dev/null
echo
echo "Kiosk: $KIOSK_DESKTOP desktop, $KIOSK_BROWSER browser, autologin as $WM_USER"
echo "Kiosk configured. Reboot to start it:  sudo systemctl reboot"
echo "Change the dashboard layout in:        $CFG/kiosk.sh  (KIOSK_URL)"
