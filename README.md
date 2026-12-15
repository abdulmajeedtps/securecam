# HomeCam

A camera viewer that works with any camera brand, on every platform: **Android phones and tablets,
Android TV / Google TV, iPhone/iPad, Apple TV, and any web browser (Windows, Mac, Linux)**.

The apps connect **directly to your cameras or NVR**, so no server is needed. There's an **optional home
server** that adds phone notifications when the app is closed, 24/7 recording, talk-back, and browser access.
The app only streams video. **It never stores videos on the phone or TV.**

| Feature | App alone (direct) | With HomeCam server |
|---|---|---|
| Live view, up to 4K / 8K, H.264 and H.265 | ✓ | ✓ |
| Grid of up to 16 cameras, any brand (RTSP) | ✓ | ✓ |
| Playback from the camera's **SD card / NVR disk** (Dahua, Hikvision) | ✓ | ✓ (also in browsers) |
| PTZ: pan/tilt/zoom + presets (Dahua, Hikvision, ONVIF) | ✓ | ✓ |
| Event alerts: motion, person, vehicle, line crossing, intrusion, doorbell… | ✓ while the app is open | ✓ always, as **phone notifications** with snapshot |
| Live audio | ✓ | ✓ |
| Talk-back through the camera speaker | | ✓ (phones, browsers) |
| Event clips / 24/7 recording on your PC | | ✓ |
| Web browser / desktop | | ✓ |
| Cameras set up once for all devices | | ✓ |

## Limits

- **Dahua cloud / DMSS cloud playback isn't available.** Dahua doesn't offer a public API for it. Playback
  from the SD card or NVR works.
- **SD/NVR playback** is built for **Dahua** (incl. Amcrest and other Dahua OEMs) and **Hikvision** (incl. HiLook, Annke).
  Other brands have no standard playback URL; use the server's recording for them.
- **Alerts without the server** only arrive while the app is open (an Android/iOS rule for apps).
- **4K in the grid:** a TV can decode only 1–2 4K streams at once, so the grid uses each camera's substream
  and full screen uses the 4K main stream. You can change this per camera.
- **4K H.265 in browsers:** Chrome/Edge on Windows/Mac (with a recent GPU) and Safari play it, Firefox doesn't.
  If a browser can't, HomeCam switches to the substream and tells you.

---

## 1. Build the app

You need **Node.js 20+**. One command checks, tests and builds everything this computer can build into `./release`:

```
./build.sh          # Mac / Linux / WSL
build.bat           # Windows
```

Or build one output at a time:

```
node build.mjs check           # type-check the app + run the server/driver tests
node build.mjs doctor          # shows what this computer can build
node build.mjs android         # → release/HomeCam-1.0.0.apk  (phones + Android TV / Google TV)
node build.mjs web             # → app/dist (browser app, served by the server)
node build.mjs server          # → release/HomeCam-server-1.0.0.zip
node build.mjs ios             # iPhone/iPad (Mac + Xcode)
node build.mjs tvos            # Apple TV (Mac + Xcode)
node build.mjs all             # everything this computer can build
```

**No Android Studio or no Mac?** Build in the cloud for free with an Expo account:

```
node build.mjs android --cloud     # prints a download link for the APK
node build.mjs ios --cloud         # needs an Apple Developer account for iPhone installs
node build.mjs tvos --cloud
```

Local Android builds need **Java JDK 17+** and the **Android SDK**. Install Android Studio, which includes both.
You can run the build on Windows, macOS, Linux or WSL.

### Install the APK on Google TV / Android TV

1. On the TV: *Settings → System → About → Android TV OS build*, then click it 7 times to enable Developer options.
2. *Settings → System → Developer options → USB debugging* (or *Wireless debugging*) **on**.
3. From your computer: `adb connect <TV-IP>` then `adb install release/HomeCam-1.0.0.apk`.
   Or copy the APK with the **Send Files to TV** app and open it with a file manager.

The same APK installs on Android phones and tablets.

---

## 2. Add your Dahua cameras (app alone)

1. Open HomeCam → **Add a camera**.
2. Brand **Dahua / Amcrest**, the **IP of the camera or NVR**, the **NVR channel** (1, 2, 3…; use 1 for a
   camera on its own), username and password.
3. Events, PTZ and Playback are set to *Dahua* automatically. Turn PTZ off for fixed cameras.
4. Press **Preview** to check it plays and see its resolution (for example `4K UHD · 3840×2160`), then **Save**.

For best quality, set the **main stream** to the highest resolution in the camera/NVR *Encode* settings.
H.265 needs about half the bandwidth of H.264.

Other brands: pick the preset, or **Other / custom RTSP** with any `rtsp://` URL. Events and PTZ then use ONVIF.

---

## 3. Optional: the HomeCam server

Runs on any always-on computer: a Windows PC, Mac, Linux, **WSL**, Raspberry Pi 4/5, or a NAS that runs Node.js.
It uses about 50 MB of RAM. It doesn't re-encode video (4K stays 4K), so CPU use stays low.

```
unzip HomeCam-server-1.0.0.zip
cd HomeCam-server
start.bat          # Windows
./start.sh         # Mac / Linux / WSL / Raspberry Pi
```

The first start downloads the **go2rtc** streaming engine into `server/bin`. You also need **ffmpeg**
(for snapshots, audio conversion and recording):
- Windows: `winget install Gyan.FFmpeg`
- Ubuntu / WSL / Raspberry Pi: `sudo apt install ffmpeg`
- macOS: `brew install ffmpeg`

Then:
- **Browser / desktop:** open `http://<server-ip>:8080`. In Chrome/Edge use *Install app* in the address bar
  to get a desktop app.
- **Phones / TVs:** *Settings → Mode: HomeCam server → `http://<server-ip>:8080` → Apply*. Cameras added on
  the server appear on every device.
- **Phone notifications:** install the free **ntfy** app (Android/iPhone) and subscribe to a hard-to-guess
  topic name. Enter the same topic in HomeCam *Settings → Phone notifications*, then press *Send test notification*.

### Running the server in WSL

WSL2 normally hides its ports from your other devices. Pick one of these:
- **Windows 11:** create `C:\Users\<you>\.wslconfig` containing
  ```
  [wsl2]
  networkingMode=mirrored
  ```
  then run `wsl --shutdown` and start WSL again. WSL then shares the PC's IP address.
- Or run the server natively on Windows with `start.bat`.

Allow these ports in Windows Firewall (or your Linux firewall):

| Port | Used for |
|---|---|
| 8080 | app/API/web (8443 = https, needed for talk-back in browsers) |
| 8554 | RTSP restream to the apps |
| 8555 (TCP+UDP) | WebRTC video in browsers |

Server data (cameras, events, recordings) lives in `server/data`. Delete it to start over.

### Watching from outside your home

Don't forward ports on your router. Install **Tailscale** (free) on the server and on your phone. It has
Android TV and Apple TV apps too. Then use the server's Tailscale IP in the app.

---

## Project layout

```
core/      camera drivers shared by app and server (pure JS): Dahua, Hikvision, ONVIF,
           digest auth, events, PTZ, SD-card search, playback URLs
app/       Expo / React Native (react-native-tvos) app: Android, Android TV, iOS, tvOS, web
server/    optional Node.js server + go2rtc: alerts, push, recording, talk-back, web
build.mjs  builds every output into ./release
```

Tests (core drivers against simulated Dahua/Hikvision devices): `cd server && npm install && npm test`
