# Releasing the app

This is about the app itself. Aircraft Data has its own numbered Data Releases, and the aircraft format has its own version in [FORMAT.md](FORMAT.md).

## Version numbers

Versions are calendar based, `YYYY.M.MICRO`: `2026.12.0` is the first release of December 2026, `2026.12.1` the second. The last number is a counter, not a day. The month has no leading zero, because npm needs valid SemVer.

The app isn't a library, so there is no API for a SemVer major number to protect. A date tells a pilot or club how old their copy is. If a release needs action from clubs, say so at the top of its notes. `formatVersion` still follows SemVer and says whether data and app work together.

## Publish a release

1. On a branch, run `npm run release`. It sets the next version in `package.json` and `package-lock.json`.
2. Commit it, alone or with the change it releases, and merge the pull request to `main`.
3. When the checks pass on `main`, GitHub Actions tags that commit `v2026.12.0` and publishes the release. Its notes list the pull requests merged since the last one, so write their titles for readers.

Don't create tags by hand. A push to `main` without a new version publishes nothing.

## Where the version shows

The aircraft list and the **More** menu show the version with the commit, such as `2026.12.0 (fb07e83)`, because a copy can deploy commits made after a release. So do the admin area, the device test and every Report's footer.
