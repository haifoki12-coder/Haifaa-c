# LabStock: phone app + shared data + notifications

LabStock is a web app that people **install on their phone like a normal app** (no App Store needed). This server gives it:
1. One shared copy of the data for the manager and all staff.
2. **Phone notifications** (free): daily expiry alert, an instant alert when someone receives an expired item, staff reports to the manager, and manager requests to staff.
3. Optional automatic **WhatsApp** messages through Twilio.

## 1. Put the server online (example: Render.com)
1. Put this folder in a private GitHub repository.
2. On render.com choose New, then Web Service, and connect the repository.
3. Build command: `npm install`. Start command: `npm start`.
4. Environment variables (see `.env.example`): `APP_KEY` (the lab access code), `MANAGER_PIN`, `DATA_FILE=/data/state.json`, `TZ_NAME`, `CONTACT_EMAIL`.
5. Add a **Disk** with mount path `/data`. Without a disk, data is erased on every restart. Disks need a paid Render plan; Railway (with a Volume) or a small VPS also work.
6. The server gives you a secure `https://...` address. Notifications and installing only work on https.

## 2. Install the app on each phone
- **Android (Chrome):** open the address, tap **Install** on the banner, or menu ⋮ then **Install app**.
- **iPhone (Safari):** open the address, tap **Share**, then **Add to Home Screen**, then open LabStock **from the Home Screen**. (iPhone only allows notifications for apps added to the Home Screen, iOS 16.4 or newer.)

Send the address and the access code to your team, for example in your WhatsApp group.

## 3. Turn on notifications
1. Open the installed app and log in.
2. Tap **Turn on notifications** on the banner and press **Allow**.
3. The manager can check it in Settings with **Send test notification**.

Each person turns it on once on their own phone.

## 4. First use
1. Log in as manager with your MANAGER_PIN and change it in Settings.
2. In Settings press **Remove demo data and start fresh**.
3. Add your team members and their phone numbers.

## Optional: automatic WhatsApp (Twilio)
Add `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_WHATSAPP_FROM`. Everyone who should receive messages first joins the Twilio WhatsApp sandbox by sending the join message from their WhatsApp.
WhatsApp only allows free text to people who messaged your number in the last 24 hours. For daily alerts to others you need an approved template: create one in Twilio with a single variable `{{1}}` and put its SID in `TWILIO_CONTENT_SID`.

## Good to know
- If two people save at exactly the same moment, the second sees a message to repeat their action.
- The access code is shared by everyone in the lab. Do not give it to outsiders.
- Back up the file at `DATA_FILE` from time to time.
