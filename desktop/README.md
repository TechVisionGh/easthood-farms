# Easthood Farms for Windows

A desktop app (Electron) with every feature of the Android app, for the CEO, managers and cashiers. It talks only to the Easthood Farms backend in `../supabase`. For Windows 10 and 11, 64-bit.

## Get the installer
1. Set the repository variable `API_BASE_URL` (see the main README).
2. Actions tab > **Desktop app** > Run workflow. When it finishes, open **Releases** and download `Easthood-Farms-Setup-....exe`.

Installed copies then offer new versions by themselves with an **Update now** button.

The installer is not signed with a paid Windows certificate, so Windows SmartScreen may say "Windows protected your PC". Choose **More info**, then **Run anyway**.

## What works differently from the phone
| On the phone | On the computer |
|---|---|
| Fingerprint lock | Windows Hello: fingerprint, face or PIN. Shown only when Windows Hello is set up |
| GPS position | Windows location, which on most computers is estimated from nearby Wi-Fi. It can be off by tens of metres, or much more on a wired computer |
| Tracking notification | A line in the side menu, and the notification area icon |
| Alerts every 15 minutes when closed | Alerts every minute. Closing the window while signed in keeps the app in the notification area; choose File > Quit to stop it |
| Take or choose a KYC photo | Webcam or picture file |
| Share a receipt | Print, copy, or save as a file |
| Share a report | Choose where to save the CSV |
| Vibration | A Windows sound for new work |

To clock in, Windows must allow location: Settings > Privacy and security > Location, turn on **Location services** and **Let desktop apps access your location**. The app has a button that opens this page.

## Keyboard and screen readers
Written for NVDA, JAWS and Narrator. Every control is a native, labelled control. The heading takes focus when a screen opens, notices are spoken, and buttons that cannot be used yet stay reachable and are read as unavailable.

| Key | Does |
|---|---|
| Alt+Left | Back |
| F5 | Refresh the screen (anything typed but not sent is cleared) |
| Ctrl+P | Print |
| Ctrl+Plus, Ctrl+Minus, Ctrl+0 | Text size |
| Ctrl+Q | Quit |
| Escape | Close a pop-up |

## Safety
- The sign-in token and waiting location points are encrypted by Windows for that Windows user. The page itself never sees the token.
- The page can call only the fixed list of requests in `main/preload.js`, loads nothing from the internet, and can use only the camera.

## Work on it
```
cd desktop
npm install
npm test
npm start
```
`npm start` says there is no server address until you edit `config.json`, or set `EF_API_BASE_URL`. To use it against a practice server, start `supabase/tests/dev_server.ts` and set `EF_API_BASE_URL=http://127.0.0.1:8787/api/v1/`.

`node test/e2e.js` runs the whole app against that practice server as the CEO, a manager and a cashier, and fails if the desktop app stops using any server feature that the Android app uses. GitHub runs it on every change.
