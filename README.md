<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/hero-dark.png">
  <img alt="DebDrop home page with the room open on a phone" src="docs/hero-light.png">
</picture>

# DebDrop

**Send files straight from one device to another.** Open a room, scan the QR code, and files go from browser to browser. They are never uploaded, and nothing is stored in between.

No app to install. No account. No waiting for an upload to finish before the other person can start downloading.

## Why it feels different

- **Direct.** Files move over an encrypted peer-to-peer connection. There is no server holding a copy.
- **Groups, not just pairs.** Up to 8 people in a room, each sharing and picking what they want.
- **Nothing lands uninvited.** Every download starts with the receiver's click. Program files are flagged before anyone opens them.
- **Rooms that close themselves.** A room takes new people for 10 minutes. The host can extend it, lock it, or remove someone.
- **Works where you are.** Phone, laptop or tablet, light or dark, in a modern browser. In Chrome and Edge, large files stream straight to disk.

## How it works

1. **Create a room.** You get a link and a QR code straight away.
2. **Invite people.** They open the link or scan the code. No sign-up.
3. **Share and download.** Drop in files. Each person chooses what to take, and it goes directly from your device to theirs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/room-dark.png">
  <img alt="A DebDrop room with shared files, live transfers and connected people" src="docs/room-light.png">
</picture>

## Under the hood

DebDrop has no backend code. Firestore carries only the handshake and room details, such as who is in the room and the names and sizes of shared files. The files themselves travel over WebRTC data channels.

- **Capacity without a server.** Firestore security rules hold every room to eight seats, its join window and the host's controls.
- **Steady at any size.** Transfers are chunked with backpressure, so sending a large file never piles up in memory.
- **Hard to abuse.** Only current members can connect. A file must match the size it was listed with. File names are cleaned of tricks that disguise `.exe` as `.txt`.
- **Tested in real browsers.** Playwright opens real Chrome tabs and moves files between them, alongside unit tests for the transfer protocol and tests for the security rules.

Built with React, TypeScript, Vite, WebRTC, Firebase (Anonymous Auth and Firestore), Vitest and Playwright.

## Run it yourself

You need Node 20+ and a Firebase project with **Anonymous** sign-in and a **Firestore** database. Put your Firebase web app config in a `.env` file:

```bash
VITE_FIREBASE_API_KEY=...
VITE_FIREBASE_AUTH_DOMAIN=...
VITE_FIREBASE_PROJECT_ID=...
VITE_FIREBASE_APP_ID=...
# Optional: turns on Firebase App Check with this reCAPTCHA Enterprise site key.
VITE_RECAPTCHA_SITE_KEY=...
```

Then deploy the security rules and start the app:

```bash
npx firebase deploy --only firestore:rules --project <your-project-id>
npm install
npm run dev
```

`npm test` runs the unit tests, and `npm run test:e2e` runs the browser tests. Deploying is a static build (`npm run build`). [vercel.json](vercel.json) adds the security headers.

## License

[MIT](LICENSE)
