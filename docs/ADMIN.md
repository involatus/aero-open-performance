# Setting up the admin area

The admin area is optional. It lets a Data Owner set up aircraft and publish Data Releases in the browser, with no JSON. Pilots never sign in. Without it, you can publish hand-written files with the command-line tool. See [FORMAT.md](FORMAT.md).

> **Keep your data private.** Don't commit real manual tables or weighing data to a public repository. Anyone with your app's address can download what you publish, because pilots need no login.

## 1. Connect file storage

In Vercel, open your project, then **Storage**, create a **Blob** store with **Private** access, and connect it to the project. Check that plan's limits and terms for your use. Vercel's Hobby plan is limited to non-commercial, personal use.

## 2. Set an admin password

Create a long random password, for example with `openssl rand -base64 24`. In your host's environment variables, add it as `ADMIN_PASSWORD`, then redeploy. It must have at least 16 characters.

Then open `/admin`, enter your name and the password, and sign in. Your name is recorded on the drafts you change and the releases you publish.

## Managing admins

- Everyone at a club uses the same password, so the recorded name isn't proof of who made a change. Keep the password to the people who need it.
- **To remove an admin or replace a leaked password,** change `ADMIN_PASSWORD` and redeploy. This signs everyone out.
- Sessions last 8 hours.

## Publishing

1. Add an aircraft, then fill in each section, entering tables exactly as printed in the manual.
2. Add hand-calculated cases, worked out by a person.
3. For a real aircraft, open **Compare tables**, compare every table with the printed manual, and confirm it. Ideally someone who didn't enter it does this. Your name and the date are recorded, and changing a table afterwards means comparing it again.
4. Open **Check**, and fix anything listed.
5. Back on the list, tick the aircraft to publish, then choose **Publish new release**. Only the ticked aircraft are checked, so an unfinished draft of another aircraft doesn't hold you up.

Aircraft you don't tick stay as pilots have them, even if you delete their draft. To take an aircraft away from pilots, withdraw it with a reason. Publishing has no override. Releases are permanent: to undo one, restore the earlier version as a draft and publish it under a new number. Pilots see a new release as a notice, and install it when they choose. A withdrawn aircraft is blocked as soon as a device sees the notice, but a device that stays offline can't learn this.

## Report address

In **Settings**, add the address pilots send Reports to, such as `reports@yourclub.example`. When a pilot shares a Report, the app copies it, so they can paste it as the recipient, and puts it at the top of the email. It never appears on screen, but it is in the published data, which anyone with the app can read, so use a role address with a spam filter rather than a person's own. Pilots get it, and any change to it, with the next release.

## Your logo

In **Settings**, add your club's logo: a PNG, JPEG or SVG file of at most 48 KB, wider than tall, on a transparent or white background. It appears about 40 px high, so leave out a tagline or fine detail that would blur. You can add a second version for dark mode; without one, the app puts your logo on a small white plate there. It appears in the app's header, on the aircraft list, in the menu and at the top of every Report, and on the app's home-screen icon and start screen. The start screen uses the dark-mode version on navy; without one, your logo sits on a white card there. Pilots get it, and any change to it, with the next release.

## Keeping up to date

Your copy doesn't update itself. The admin area shows its version at the bottom, and a notice with a link to the release notes when a newer one exists. To update, pull the changes into your copy and redeploy. We recommend turning on Dependabot alerts on your copy, because security fixes can be urgent.
