# Hotspot Walkie

Push-to-talk and 1-to-1 video over a phone hotspot, no internet needed.

    web/      the app (host these files)
    server/   relay.js (no npm packages), make-certs.sh
    android/  optional WebView wrapper with volume-key PTT
    PROTOCOL.md

## Why setup matters
Browsers only allow mic, camera and service workers on HTTPS or `localhost`.
A joining phone that opens `http://192.168.x.x:8787` will load the page but cannot talk.
Use one of the two setups below.

## Setup A: install from HTTPS once (recommended, Android Chrome)
1. Put the contents of `web/` on any HTTPS static host (GitHub Pages, for example).
2. While online, open that URL on every phone and use "Add to Home screen".
3. While online, on the host phone install Termux, run `pkg install nodejs`, and copy `server/` and `web/` over.
4. Offline: turn on the hotspot, run `node server/relay.js`.
5. Host: open the app, choose HOST, Connect. Others: choose JOIN, enter the host IP and PIN, or tap
   "Scan QR code" and scan the host's Invite code.
6. Accept Chrome's "local network" permission prompt when it appears.

This relies on Chrome letting an HTTPS page open `ws://` to a private IP literal after that prompt.
Safari blocks it; use setup B for iPhones.

## Setup B: the relay serves everything over HTTPS (never online)
1. On the host phone: `pkg install nodejs openssl-tool`
2. `sh server/make-certs.sh 192.168.43.1` (use your hotspot IP)
3. `node server/relay.js --cert server/certs/server.crt --key server/certs/server.key`
4. On each other phone, get `server/certs/ca.crt` (share it directly, or download
   `https://<ip>:8787/ca.crt` and accept the one-time warning), then install it under
   Settings > Security > Install a certificate > CA certificate. Menu names vary by phone.
5. Open `https://<ip>:8787`.

Installing a CA lets its holder impersonate websites to that phone. Only install your own, and keep `ca.key` private.
Many Android versions change the hotspot subnet when it restarts. Re-run step 2 with the new IP; the CA stays valid,
but the app's address (and so its saved settings and offline cache) changes.

## Updating
- Setup A: edit the files, **change `VERSION` in `sw.js`**, upload. Each phone downloads the new version the next
  time the app is open with internet, then shows "Update downloaded. Tap to restart."
- Setup B: update the files on the host phone (copy or `git pull`), change `VERSION`, and phones pick it up
  from the relay.
- The relay itself does not update automatically.

## WebView
See `android/`. Set `APP_URL`, then call `window.onHardwarePTT(true/false)` from native keys (volume-down is wired up).

## Behaviour
- One speaker per channel, cut off at 45 s. `ALL` reaches everyone; tuning to `ALL` does not monitor the channels.
- The mic stays open (but muted and unsent) while you are in a room, so PTT is instant; Android shows its mic indicator.
- Backgrounding the app releases PTT. Phones may suspend a background tab, so keep the app on screen.
- The room PIN separates groups. It is not a password: anyone on the hotspot can join if they guess it.

## Check on your own phones first
- **Host phone as a participant.** Some Android builds do not expose the hotspot interface to WebRTC. If joiners
  connect to each other but never to the host ("linking..."), run the relay on the host phone but talk from another one.
- Hotspot "client isolation" (on some routers and phones) blocks phone-to-phone traffic entirely.
- The relay tries to detect the host IP. If Invite says "not detected", type it in.
