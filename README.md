# Test Live

Any of these sound familiar?

- You're testing live features in your player, but there's no suitable test stream?
- You're testing program changes, but don't want to wait for the end of the current program in a real stream every time?
- You're testing rendition changes, but it's hard to see which rendition is playing?

Make your own test streams in a couple of clicks!

![Demo](docs/demo.gif)

## Features

- Multiple channels with different settings.
- HLS and DASH streams, an audio track that beeps at each program change, and two subtitle tracks.
- Simple, efficient frames with configurable burned-in info, like the clock, the rendition and the program.
- Inject program changes and outages on demand.
- Playable on other devices on the same network via URL or QR code.
- Settings for DVR, segment duration, frame rate and renditions.
- Keeps your Mac awake while streaming, if you want.
- HTTPS support.
- Settings are stored locally. No login. No subscription.

## Install

You need a Mac with Apple Silicon (M1 or later).

1. Get the latest `Test-Live-<version>-arm64.dmg` and open it.
2. Drag **Test Live** to **Applications**.
3. **The first time**, macOS stops the app, because it isn't from an identified developer (sorry). To allow it once: open it, click **Done** when macOS says it can't check it, go to **System Settings → Privacy & Security**, click **Open Anyway** next to "Test Live was blocked", and confirm.
4. When you start your first channel, macOS may ask whether Test Live may **accept incoming network connections**. Click **Allow**, or phones and other computers can't reach your streams.

Rather skip step 3, or not have to trust a download from me? Build the app yourself: macOS doesn't stop apps you build on your own Mac. Clone this repo and run `yarn install && yarn dist` (you need Node 24+ and Yarn 4), then install from `dist/Test-Live-<version>-arm64.dmg`. See [Building from source](docs/app.md#building-from-source).

That's it: streams use plain HTTP, which works everywhere without any setup. If you need HTTPS (say, for a web app served over HTTPS), turn it on in **App settings → HTTPS**: **Trust on this Mac** asks once for your password, and **Set up a device** shows how to make a phone trust it too.

## How to use it

- **Start a channel:** pick **Default** and click **Start**. The preview shows the stream, with a big clock, the program and the rendition burned into the picture.
- **Play it in your player:** copy the **HLS** or **DASH** URL from the **Stream URLs** card. **This Mac** URLs are for this Mac; **Network** URLs are for other devices, with QR codes for phones.
- **Live controls:**
  - **Program change** starts the next program: a new background color, a short beep and a program marker in the manifest.
  - **Start outage** / **End outage** stops and resumes the segments: a real gap, as when an encoder fails.
  - **End stream** finishes the stream (the DVR window stays seekable). **Go live again** starts it anew; players have to reload for that, as with any real stream.
  - Changes take effect at the next segment boundary and reach a player after its live delay (often 20–30 s).
- **More channels:** click **+** next to **Channels**. Each channel has its own URLs and settings: a name, DVR (seek back up to 1 hour), what's burned into the picture, and under **Advanced** the segment length, frame rate and renditions.
- **Phones and tablets:** use the **Network** URLs or scan a QR code. The phone has to be on the same network as your Mac.

Channels and settings are kept between launches, but nothing starts by itself. Closing the window keeps your streams running (click the Dock icon to get it back); **⌘Q** stops them all. By default your Mac stays awake while players are watching (see **App settings**).

## Troubleshooting

- **"Test Live is damaged" or "can't be opened":** that's the first-launch check. Do step 3 of the install.
- **A port is taken:** Test Live picks the next free one and says so on the Stream URLs card. The URLs shown are always the right ones. You can pick other ports in **App settings**.
- **A phone can't connect:** check that it's on the same Wi-Fi as your Mac and uses a **Network** URL, not a `localhost` one. Check that Test Live may accept incoming connections: **System Settings → Network → Firewall → Options**. Some guest and office networks don't let devices talk to each other: try another network or your phone's hotspot.
- **The certificate isn't trusted (HTTPS):** on this Mac, use **App settings → HTTPS → Trust on this Mac**. On a phone, follow **Set up a device** to the end: iPhones also need full trust turned on under **Settings → General → About → Certificate Trust Settings**. Or turn HTTPS off: plain HTTP needs none of this.
- **FFmpeg is missing or doesn't work:** reinstall Test Live from its `.dmg`.

The app shows what went wrong and what to do in place, usually with a **Try again** button.

## More

- [How the engine works](docs/engine.md): segments, manifests, URLs, the control API, HTTPS and device setup.
- [How the app works](docs/app.md): the UI, the lifecycle, error states, tests, and **building it from source** (`yarn dist`).
- [Licenses](docs/licenses.md): Test Live bundles FFmpeg (GPL v3), mkcert, hls.js, Shaka Player, dash.js and others.
