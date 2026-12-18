# KevCast Player

KevCast Player is the app that runs on each screen. It is available for Windows, macOS and Linux,
including the Raspberry Pi 4/5 (64-bit). A plain web browser can also act as a player; see [Browser players](#browser-players).

## Features at a glance

| | Player app | Browser player |
|---|---|---|
| Finds the server automatically | ✅ | – (type the address) |
| Fullscreen kiosk, starts at login | ✅ | Depends on the device |
| Stays in front of pop-ups (Software Center, updaters, dialogs) | ✅ | – |
| Can only be closed with **Alt+Q** | ✅ | – |
| Whole schedule stored on the device for offline playback | ✅ on disk, including videos | ⚠️ needs HTTPS, images/slides only |
| Survives server outage at power-on | ✅ | ⚠️ needs HTTPS |
| Self-healing (crash/hang/nightly refresh) | ✅ | – |
| Screenshots in the admin | ✅ | – |
| Weekly or daily restart (Windows updates) | ✅ | – |
| Shows web pages that refuse to be embedded | ✅ | – (they stay blank) |
| Zero-touch roll-out with `player.json` | ✅ | – |
| Keeps the display awake | ✅ | Wake Lock API, if supported |

## Recommended hardware

- **Windows**: any mini-PC or NUC (Intel N100 or better), or a PC behind the TV. Windows 10/11 Pro is handy for auto-login and Group Policy.
- **Linux**: an Intel N100 mini-PC with Ubuntu or Debian, or a **Raspberry Pi 5 / Pi 4 (4 GB)** with Raspberry Pi OS 64-bit (Desktop).
- **macOS**: a Mac mini.
- A wired network is more reliable than Wi-Fi for signage.
- Turn on **automatic login** for the screen's user account, so the player starts after a power cut.

## Installing

Download the installer for your platform from the GitHub *Build* workflow artifacts, or build it yourself
(see [Development](development.md#building-the-desktop-apps)).

| Platform | File | Notes |
|---|---|---|
| Windows | `KevCast-Player-x.y.z-win-x64.exe` | One-click install for all users, starts right away |
| Windows (managed) | `KevCast-Player-x.y.z-win-x64.msi` | For GPO, Intune or SCCM; see [roll-out](rollout.md) |
| macOS | `KevCast-Player-x.y.z-mac-arm64.dmg` / `-x64.dmg` | Drag to Applications |
| Linux / Pi | `KevCast-Player-x.y.z-linux-arm64.deb` / `-amd64.deb` | `sudo apt install ./KevCast-Player-*.deb` |
| Linux (portable) | `KevCast-Player-x.y.z-linux-x86_64.AppImage` | `chmod +x` and run (needs `libfuse2`) |


### First start on a Mac
KevCast's Mac apps are not yet signed with an Apple Developer certificate, so macOS asks for confirmation the first time:
1. Open the `.dmg` and drag the app to **Applications**.
2. Open the app. macOS says it can't verify the developer. Click **Done** (or **OK**).
3. Open **System Settings → Privacy & Security**, scroll down to the message about the app, and click **Open Anyway**. Confirm with your password.

You only do this once. If macOS says the app **is damaged** (Dutch: *"is beschadigd"*), you have a
version from before 0.2.2. Install the latest release, or run this once in Terminal:
```bash
xattr -cr "/Applications/KevCast Player.app"
```

## First start

![Pairing screen](images/player-pairing.png)


1. Start KevCast Player. It searches the network for KevCast servers (UDP 41234).
2. **One server found**: the player connects automatically. **Several found**: pick one with Tab and Enter, or the mouse. **None found**: type the address, e.g. `192.168.1.20` (port 8080 is assumed) or `signage.company.com`.
3. The screen shows **"Connect this screen"** and a 6-character code.
4. In the admin: **Displays → Add display**, enter the code. Done. The screen starts playing within seconds.

With a [provisioning key](rollout.md) steps 2–4 happen automatically.

## Keyboard shortcuts

Use these with a keyboard plugged into the screen's computer:

| Shortcut | Action |
|---|---|
| **Alt+Q** | **Exit the player.** This is the only way to close it. |
| Ctrl+Shift+K | Choose another server |
| Ctrl+Shift+R | Reset pairing: the screen registers again and shows a new code |
| Ctrl+Shift+W | Toggle between fullscreen kiosk and a normal window (handy for setup) |
| → (right arrow) | Skip to the next item |

### Closing the player
On a public screen the player must not be closed by accident or by passers-by. It therefore ignores:
- Alt+F4 and Cmd+Q
- the window close button (windowed mode)
- quit requests from the taskbar or dock
- other apps trying to quit it
- minimising: the window restores itself

Only the **exit shortcut** closes it. The default is **Alt+Q** (Option+Q on a Mac). To use a different combination,
set `exitShortcut` in [player.json](configuration.md#playerjson), for example `"Control+Alt+Shift+F12"`.

Shutting down, restarting or logging off the computer always works; the player doesn't block it.

> The player can't block operating-system key combinations such as Ctrl+Alt+Del or Win+L. To lock
> down a screen PC completely, also use Windows *Assigned Access* or *Shell Launcher*, or a restricted
> Linux user account.

## Always in front

The Player app keeps its window above all other windows. When another program opens a window over it (Software
Center/SCCM, an updater, a "restart your computer" dialog), the player takes the front back within about two seconds,
so the content stays visible. The connect window (Ctrl+Shift+K) is the exception while it is open.
Set `"alwaysOnTop": false` in [player.json](configuration.md#playerjson) to switch this off, for example on a PC that
is also used for other work.

Windows' own notifications (toasts) are suppressed by Windows itself while a fullscreen app is in front, through
*Focus assist / Do not disturb*. For SCCM, also see the [roll-out guide](rollout.md#windows-group-policy-intune-or-sccm).

## Offline playback

![A PowerPoint slide on a screen](images/player-slide.png)


Every screen keeps the content it needs on its own disk:

- When the schedule changes, the player downloads **every** image, slide and video that **any** schedule entry or
  its default playlist can show, including content scheduled for next week that it has never played.
- Media is served from disk from then on, so the network is only used once per file.
- The latest schedule and the player program itself are stored too. If the server or network is down,
  the screen keeps following the schedule. This still works after a **power cut while the server is unreachable**.
- Files no longer used by any playlist are deleted automatically, after all current files have downloaded.
- When the server comes back, the player picks up changes within seconds.

The admin shows the state on each display card: **Offline: Ready 24/24 files · 312 MB**.
*Downloading* or *Partial* means the screen isn't fully offline-ready yet.

| OS | Cache location |
|---|---|
| Windows | `%APPDATA%\KevCast Player\offline-cache` |
| macOS | `~/Library/Application Support/KevCast Player/offline-cache` |
| Linux | `~/.config/KevCast Player/offline-cache` |

Web-page items and live data (heartbeats, screenshots) need a connection. A web-page item shows an
error while offline; consider a short duration for those.

## Weekly restart

Screens that run for months need an occasional fresh start. On Windows, they also need restarts to install updates.
Every screen with the Player app therefore restarts automatically: once a week (the default, **Sunday at 03:00**) or
every day at a set time.

| OS | What happens |
|---|---|
| **Windows** | The computer restarts, with a one-minute warning, so pending Windows updates get installed. KevCast Player starts again at sign-in. |
| **macOS / Linux** | The player app restarts. To reboot the whole computer instead, set `rebootCommand` in [player.json](configuration.md#playerjson), e.g. `"sudo /sbin/reboot"` (needs a sudoers rule for the screen user). |

- Set it **for all screens at once** under **Settings → General → Automatic restart of the screens** (administrators):
  *Every* **day** or a day of the week, and the time; or untick *Restart automatically* to switch it off. Screens pick
  up the change right away.
- A screen can have its own time: **Displays → Settings → Automatic restart → Own time for this screen**. Choose *Like all
  screens* to follow the server setting again. *Use this for all screens* in Settings puts every screen back on it.
- The player remembers the setting, so the restart also happens while the server is unreachable.
- It runs within 30 minutes of the planned time, at most once that day.
- Set `"weeklyRestart": false` in `player.json` to forbid restarts on a particular device, whatever the Web Studio says.

> Windows restarts are allowed for normal users on Windows 10/11 Pro and Enterprise by default. If a policy
> blocks it, the player restarts itself instead. Make sure the screen PC signs in automatically after a restart.

## Updating players from the server

Like Acronis or PDQ Deploy, the KevCast server can install a new Player version on screens itself, also when the
person signed in on the screen is not an administrator. An administrator enters an account once; the server connects
to each screen with it, copies the installer over and installs it. The account stays on the server, encrypted with the
server's key, and is never sent to screens.

| Screens | How the server connects | Account |
|---|---|---|
| **Windows** | **WinRM** (PowerShell remoting), port 5985, or 5986 with HTTPS | A domain account in the screen's local **Administrators** group, e.g. `CORP\kevcast-admin` |
| **Linux / Raspberry Pi** | **SSH**, port 22 | A user that may use `sudo` (or `root`) |
| macOS | not supported yet: update with your MDM | – |

### One-time setup

**Windows screens** (for example with Group Policy or SCCM):
- Turn on WinRM: `Enable-PSRemoting -Force`, or the GPO *Computer Configuration → Administrative Templates →
  Windows Components → Windows Remote Management → WinRM Service → Allow remote server management through WinRM*.
- Allow TCP 5985 (or 5986) in the firewall **from the KevCast server**.
- Put the account in the local Administrators group (GPO *Restricted Groups* or *Local Users and Groups*). A domain
  account works straight away. A *local* account also needs `LocalAccountTokenFilterPolicy = 1`, because Windows
  otherwise strips its admin rights over the network.

**Connect by computer name or IP address.** With *Computer name (domain)* the server uses the name the screen reports,
with Kerberos: nothing else to set up in a domain. *IP address* works too (for example in a workgroup), but Windows
then needs either **HTTPS** (a WinRM HTTPS listener on the screens) or the screens in the server's **TrustedHosts**:
```powershell
Set-Item WSMan:\localhost\Client\TrustedHosts -Value '10.0.20.*' -Force
```

**The KevCast server** uses PowerShell for WinRM:
- On **Windows** that's built in.
- On **Linux**, install PowerShell 7 (`pwsh`) and, once, its WinRM support:
  `pwsh -Command "Install-Module PSWSMan -Force; Install-WSMan"` (as root).

**Linux / Raspberry Pi screens**: `sudo apt install openssh-server` and a user that may use `sudo` with its password
(the `pi` user on Raspberry Pi OS can). The server remembers each screen's SSH key the first time and refuses a
different one later; after reinstalling a screen, click **Forget SSH key** on its card.

### Updating

1. **Settings → Player updates**: enter the accounts and click **Save accounts**.
2. Get the installers: **Download the latest from GitHub** (the server needs internet access to github.com), or
   **Upload installers…** with these files from a [release](https://github.com/Tahtk3v/kevcast/releases), with their
   names unchanged (the server reads the version, system and processor from the name):

   | Screens | Upload |
   |---|---|
   | Windows | `KevCast-Player-x.y.z-win-x64.msi` **and** `KevCast-Player-x.y.z-win-x64.exe` |
   | Linux PC (Intel/AMD) | `KevCast-Player-x.y.z-linux-amd64.deb` |
   | Raspberry Pi 4/5 (64-bit) | `KevCast-Player-x.y.z-linux-arm64.deb` |

   Not the combined `KevCast-Setup-…exe`, the `KevCast-Server-…` or the `KevCast-Studio-…` files. Each Windows screen
   gets the kind it was installed with: the MSI where the Player came from the MSI (SCCM, Intune, GPO), the .exe
   otherwise. A screen set up with the combined `KevCast-Setup` is moved to the separate Player: the old copy in
   `C:\Program Files\KevCast\Player` is removed and the new one starts at sign-in in its place.
3. **Displays → Update players**: choose the screens (all, a group or the ones you ticked), the version, and whether
   Windows screens restart afterwards (recommended; otherwise the player is started again in the signed-in user's
   session). Linux screens always restart.

**Screens with an unknown system.** The server knows a screen's system from what the Player reports, or else from its
user agent (`KevCastPlayer/0.9.2 (win32; SCREEN-NAME)`). When neither is there, the screen shows *Player —* and the
*Update players* dialog asks what to treat such screens as: skip them (the default), Windows, Linux PC or Raspberry Pi.
Choose only when you're sure; with the wrong choice the connection or installer simply fails and nothing changes.

Each screen card shows its Player version and how the update goes: *Updating to …*, *Updated to …, restarting…*,
*Updated to …* once the screen reports the new version, or *Update failed* with the reason. The server updates three
screens at a time. Windows screens get the same kind of installer they were installed with (MSI or .exe).


Web pages in a playlist or schedule are shown full-screen, using the **zoom** and **reload** settings from the Web Studio.

![A web page on a screen](images/player-webpage.png)

Many sites (public transport departures, traffic maps, Microsoft and Google pages) send headers that forbid
showing them inside another page. The Player app removes those two headers (`X-Frame-Options` and CSP
`frame-ancestors`) for the pages inside a playlist, so they display normally. A browser player can't do that,
so such sites stay blank there.

Web pages are live, so they need a network connection. All other content keeps playing offline.

## Self-healing

- If the server is unreachable at power-on and nothing is cached yet, a *Connecting…* screen appears. The player retries every 10 seconds.
- If the display process crashes it is restarted. If it hangs for 30 seconds it is restarted.
- Every night at 04:00 (`nightlyReload`) the player refreshes itself to stay fresh on screens that run for months.
- Display sleep and screensavers are blocked while the player runs.
- **Reload** in the admin restarts the player remotely.

## Screenshots

App players send a small screenshot (960 px wide) every 5 minutes, and immediately when you click 📷 in the admin.
Only the most recent screenshot per display is kept on the server.

## Browser players

Any modern browser can be a player. **Make the browser open this page:**

```
http://<server-address>:8080/player/
```

- `<server-address>` is the IP address or name of the computer running KevCast Server, e.g. `http://192.168.1.20:8080/player/`.
- Not sure of the address? Open `http://<server>:8080/` (the start page) on any computer, or look at **Displays → Connect another screen** in the Web Studio. Both list the exact player address with a copy button. The Windows installer also shows it on its last page.
- Don't use `localhost` unless the browser runs on the server itself.
- The page shows a 6-character code. Enter it in **Displays → Add display**.
- Set this page as the browser's **start page** or kiosk URL, so the screen comes back by itself after a restart.

- **Fullscreen**: press F11, double-click, or press `F` on the page. On Chrome/Edge use kiosk mode, for example:
  `msedge --kiosk http://server:8080/player/ --edge-kiosk-type=fullscreen`
  `chromium --kiosk --noerrdialogs --autoplay-policy=no-user-gesture-required http://server:8080/player/`
- **Smart TVs, Android TV and ChromeOS**: use the built-in browser or a kiosk-browser app pointed at the player address.
- **Offline** in a browser needs a service worker. Browsers only allow those on **HTTPS** (or `localhost`).
  Put KevCast behind HTTPS (see [installation](installation.md#https-and-a-friendly-address-optional)) to get
  offline playback in browsers. Videos are not stored offline in browsers. The app has none of these limits.
- **Pairing** is stored in the browser's local storage. Clearing site data (or opening `/player/?reset=1`) shows a new code.
- **Preview** a playlist (admin login required): `/player/?preview=<playlistId>`.
