# World Monitor for macOS

A one-click app for the Podman version of World Monitor. Double-click it and
it starts Podman if it needs to, starts the containers, waits for the
dashboard and opens it in your browser. If World Monitor is already running,
it asks whether to **Open**, **Update** or **Stop** it.

<img src="icon.png" width="128" alt="World Monitor app icon: a green-gridded globe with orange hotspots">

## Install (once per Mac)

You need [Podman Desktop](https://podman-desktop.io/downloads) installed and
opened once, with Compose set up (Podman Desktop offers this during its
onboarding). Then, in Terminal:

```bash
git clone https://github.com/ryannix123/worldmonitor-redhat.git
./worldmonitor-redhat/podman/macos/build-app.sh
```

That puts **World Monitor** in `~/Applications`, so it shows up in Launchpad
and Spotlight. Drag it to the Dock if you like.

Build it on the Mac that will run it. A copy built on one Mac and AirDropped
or emailed to another is quarantined, and Gatekeeper won't open it.

## First launch

1. If this Mac has never run Podman, the app creates Podman's VM: rootless,
   with half the Mac's cores (2 to 6) and half its memory (4 to 8 GB). This
   takes a few minutes.
2. It asks for your **OpenRouter key** (create one at
   [openrouter.ai/keys](https://openrouter.ai/keys)). The key is saved in
   `podman/.env` on this Mac and nowhere else.
3. It downloads the containers (about 1.5 GB) and opens
   <http://localhost:3000>. The map and news appear right away; the other
   panels fill in over 15 to 20 minutes.

Optional data-source keys (Windy, ACLED, DTM and others) aren't asked for in
the app. Add them in Terminal with `./podman/deploy.sh -keys`, then choose
**Update** in the app.

## Every launch after that

| World Monitor is... | The app... |
|---|---|
| stopped | starts it and opens the dashboard |
| running | offers **Open**, **Update** (latest nightly build) or **Stop** |

**Stop** keeps your data. If nothing else is running in Podman, it also offers
to shut Podman down to save memory and battery.

## When something goes wrong

The error dialog has a **Show Log** button. The log is
`~/Library/Logs/World Monitor.log`, and every step the app takes is in it.

| Message | Fix |
|---|---|
| Podman isn't installed | Install Podman Desktop, open it once, launch again |
| Podman can't run multi-container apps | Podman Desktop: Settings > Resources > Compose, or `brew install podman-compose` |
| Can't find the World Monitor folder | You moved the checkout. Run `build-app.sh` again from its new location |
| Dashboard didn't answer within three minutes | Wait a minute and launch again; if it repeats, check the log |

To change a mistyped OpenRouter key, run `./podman/deploy.sh -reset` in
Terminal.

## How it works

| File | Role |
|---|---|
| `World Monitor.applescript` | The app: dialogs and the progress window, nothing else |
| `launcher.sh` | Everything that touches Podman; wraps `../deploy.sh` |
| `build-app.sh` | Compiles the app with `osacompile` and adds the icon. Uses only tools that ship with macOS, so no Xcode |
| `icon.png` | The 1024 px icon; `build-app.sh` turns it into an `.icns` |

The app runs `launcher.sh` from the checkout every time, so `git pull` picks up
fixes without a rebuild. Rebuild only after moving the folder, or when
`World Monitor.applescript` itself changes.

## Uninstall

Stop World Monitor from the app, then drag **World Monitor** from
`~/Applications` to the Trash. Your data and keys stay in the checkout, so
deleting the folder removes them too.
