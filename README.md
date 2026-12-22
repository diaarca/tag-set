# TagSet

<img src="wrapper/assets/icon.png" alt="TagSet app icon" width="96" height="96">

A local music library with tags, inherited playlists, and YouTube Music playback. Electron runs the desktop app. Android and iOS share the same interface. iOS uses native AVPlayer audio and queue handling. No local server is required. [Source code](https://github.com/diaarca/tag-set).

Songs automatically get artist tags and, when album metadata is available, album tags. Tag names are shared across the library, so matching names reuse the same tag. Automatic tags with no direct or inherited songs are removed, even if pinned. Parent tags include their descendants' songs without duplicates or cycles. Tags support pins, renaming, and deletion. Search or import songs and playlists, play collections in order or shuffled, and transfer libraries via JSON. Repeat-all is enabled by default. Space toggles playback while the app is focused. The **Sleep timer** pauses playback after a chosen duration, including in the background on iOS. The timer keeps counting while paused and resets when the app quits.

Use **Sort by** in All songs or any tag playlist to order songs by date added to the library, title, first credited artist, or album. **Play collection** uses that order when starting a queue. Older songs without a stored date follow their original library insertion order. Songs without an album appear last in either direction.

In **Search music**, use the quick search or choose **Search by fields**. Fill any combination of song title, artist, and album. Results must match every field you fill.

Use the song checkboxes to select songs, then **Edit tags** to add or remove a tag in bulk. The header checkbox selects all visible search results. Changing the search or collection clears selection. Delete/Backspace asks to remove the current tag from selected songs or permanently delete them from **All songs**. Removing a tag excludes those songs from automatic and inherited membership without editing their metadata. Another membership path can still include them in a parent tag. To restore a removed song, tag it directly or attach a child tag that includes it. Library exports and sharing preserve exclusions and album tags. Update all devices before opening or syncing a library containing album tags.

On phones, a fixed bottom bar shows the song and playback controls. Tap its cover/title to open Now Playing. Use **Back to library** or swipe down from the top of the panel to return. Desktop and tablet layouts use a player panel.

## Run

```sh
git clone https://github.com/diaarca/tag-set.git
cd tag-set
nix develop
npm ci
npm start
```

Direnv loads the same environment automatically. Nix provides Node.js, Electron, and XcodeGen on macOS. Quit fully with **Command-Q** before relaunching changes on Mac.

| Command                  | Usage                                                                              |
| ------------------------ | ---------------------------------------------------------------------------------- |
| `npm start`              | Build and launch the desktop app.                                                  |
| `npm run build`          | Build the shared interface into `wrapper/bundle`.                                  |
| `npm run check`          | Check types, lint, formatting, tests, and build.                                   |
| `npm run test:desktop`   | Run isolated Electron navigation and interface checks; requires a desktop session. |
| `nix run .#dmg`          | Build an Apple Silicon macOS disk image.                                           |
| `nix run .#windows`      | Build a Windows x64 installer.                                                     |
| `nix run .#linux`        | Build a Linux x64 archive.                                                         |
| `nix run .#linux-arm64`  | Build a Linux ARM64 archive.                                                       |
| `nix run .#ios`          | Build an unsigned iOS archive; use Xcode or the install command below to install.  |
| `nix run .#ios -- --ipa` | Build the iOS archive and an unsigned IPA for SideStore.                           |
| `nix run .#xcode`        | Build the current interface and open the iOS project in Xcode.                     |

Packages are written to `dist/releases`. Windows/Linux packages can be built on macOS or Linux. The DMG requires Apple Silicon macOS. Installed apps need no Nix or Node.js. Linux requires desktop libraries and Chromium sandbox support.

## Releases

Published packages are available on [GitHub Releases](https://github.com/diaarca/tag-set/releases). The workflow packages a macOS Apple Silicon DMG, a Windows x64 installer, Linux x64/ARM64 archives, and two unsigned iOS downloads for Xcode and SideStore. It can also include a signed Android APK. Each release includes `SHA256SUMS.txt` for verifying downloads.

To prepare a release, merge the desired changes and set `package.json` and its lockfile to the release version. Tag that commit as `vVERSION` and push the tag, then open **Actions → Release → Run workflow** on `main` and enter the existing tag. The tag must match the package version, for example `v0.1.0`. The workflow checks source, builds the packages, and creates a **draft** after both build jobs succeed. Review its notes and packages before publishing manually. An existing release is never overwritten; if a failed upload leaves a partial draft, delete that draft before retrying. Release builds do not run on ordinary pushes or pull requests.

## iPhone and iPad

TagSet requires iOS 17 or later. To install from source, use full Xcode on a Mac. From the repository root:

```sh
nix run .#xcode
```

The command builds the interface and updates the generated project when needed. Select **TagSet-iOS**, your connected iPhone, automatic signing, and your Personal Team. Press **Command-R** to install and launch. Enable Developer Mode on the phone. Keep signing overrides in the ignored `apple/Config/Signing.local.xcconfig`; an existing project team is preserved there on the first update. Other settings made only in Xcode may be replaced. The first build downloads the pinned YouTubeKit Swift package.

iOS resolves HLS streams locally and plays them natively, including while locked or using another app. The native queue handles next/previous, shuffle, repeat, and lock-screen controls with cover artwork. Returning to TagSet refreshes the displayed track and position. Force-quitting the app stops playback. No Google sign-in is used on iOS, so restricted songs or songs without a playable HLS stream may be unavailable. Extraction is unofficial and may need updates when YouTube changes.

For command-line installation using the configured team:

```sh
nix run .#ios -- --list-devices
nix run .#ios -- --device DEVICE_ID --allow-provisioning-updates
```

`--team TEAM_ID` overrides the configured team. `--allow-provisioning-updates` lets Xcode manage signing profiles. Free Personal Team profiles expire after seven days; reinstall to renew.

To install with [SideStore](https://docs.sidestore.io/docs/installation/install.html), save the `-sidestore.ipa` from GitHub Releases to Files and select it in **SideStore → My Apps → +**. SideStore signs the IPA on installation. With a free Apple Account, refresh it every seven days using Wi-Fi and LocalDevVPN. Both installs appear as **TagSet** and keep separate local libraries and settings.

## Android

On Android 8.0 or later, download the APK and open it. Android may ask you to allow installs from that browser or file manager. TagSet uses signed-out YouTube Music playback while the app is in the foreground. If the first song stalls, tap **Open YouTube Music** in Now Playing to check for a consent prompt. Libraries are device-local and can be moved through JSON import and export.

On Apple Silicon macOS or x64 Linux, accept the Android SDK license and build a locally signed preview after installing the Node dependencies:

```sh
NIXPKGS_ACCEPT_ANDROID_SDK_LICENSE=1 nix run --impure .#android
```

The preview APK in `dist/releases` installs alongside a signed release with its own library. Build a distribution APK with `-- --release` and set `ANDROID_KEYSTORE` to a PKCS#12 keystore with alias `tagset` and `ANDROID_KEYSTORE_PASSWORD` to its password. To include it in a GitHub release, save the base64-encoded keystore and password as `ANDROID_KEYSTORE_BASE64` and `ANDROID_KEYSTORE_PASSWORD` repository secrets, then enable **android** when running the Release workflow. Back up the signing key privately and reuse it for upgrades.

## Settings

Open **Settings** in the sidebar. Choose English (default) or French for the interface. Automatic loudness normalization reduces loud tracks using available YouTube metadata. Quiet tracks and tracks without metadata keep their usual volume. On iOS, metadata loads independently of playback, so the reduction may apply shortly after a song starts. Normalization does not change the device volume.

Set a minimum song count to hide small artist tags from the sidebar. The default `0` shows all tags; pinned and created tags are always shown. Hidden tags remain available in editors.

**Refresh from YouTube Music** reports unavailable songs and fills missing album names and tags when the catalog provides them. You can also edit album names in song details or fill them by reimporting a playlist.

Open **Listening recap**, choose a date range, and select **Show recap** for listening time and your top songs, artists, and albums. History starts when you use a version with this feature and includes native iOS playback while locked. TagSet stores it in `listening-history.json` alongside the selected library and includes it in GitHub sharing. Library-only JSON exports and library reset leave listening history separate.

On desktop and iOS, **Library folder** selects where `library.json` and `listening-history.json` are stored. Choose a local folder or one synced by iCloud Drive or another file provider. On iOS, use the Files picker. An empty folder receives a copy of your current library and listening history. A folder with existing listening history uses that history; otherwise, your current history is copied there. Existing device history is copied to an already selected folder on first use when no history file exists there. An existing library requires **Replace current library** or **Cancel**. The previous file stays in its original folder. Switching stops playback and makes GitHub sharing use the selected library. **Use default folder** returns to device storage using the same confirmation flow.

Choose the folder separately on each device. Wait for the provider to finish syncing, then use **Reload library** or reopen TagSet to read external changes. Avoid simultaneous edits: cloud-provider conflicts are not merged automatically. Settings and credentials stay private on each device.

**Reset library** asks for confirmation, then removes all songs and tags from the selected file and stops playback. Export a backup first if needed. Cloud folders sync this reset; GitHub changes only when you push. Settings and credentials are kept.

For GitHub sharing on desktop and iOS, create an initialized repository and a fine-grained personal access token with **Contents: read and write** for that repository. Enter `owner/repo`, its branch, and the token, then save the connection. A private repository keeps your library private. No Git installation is needed.

**Pull from GitHub** merges additions and may restore locally deleted items. To publish local deletions, use **Push to GitHub** directly. Push writes `library.json` and `listening-history.json` together in one commit at the repository root, using the same two-file layout as the selected local folder. Pull also reads the older combined `tagset-library.json` when `library.json` is absent. The old file is kept as a backup and is no longer updated after switching to the two-file layout. Pull merges listening recorded on updated devices without duplicating playback already shared. Update all devices before syncing with the two-file GitHub layout. Older history has no device identifiers, so overlapping older daily totals are merged using the larger total. If this session has no known version of the remote library, confirm replacement when prompted. GitHub rejects the whole update if the branch changed since the version used for the push. Tokens are stored separately in the desktop system keychain or iOS Keychain. Linux requires an available system keyring.

## Data and limits

Default libraries use `TagSet/library.json` in Electron's application-data directory (`~/Library/Application Support/TagSet` on macOS) and in iOS Application Support. Android saves `library.json` in the app's private storage. Desktop moves the old `Setwise Wrapper` folder to `TagSet` on first launch if the new folder does not exist; if both exist, it leaves the old one untouched. Desktop bundle/encryption identities, Windows installer keys, the YouTube Music session partition, and the iOS Keychain service retain their legacy identifiers for compatibility. The iOS bundle ID now uses TagSet, so iOS installs it as a separate app; export a device-local library from the old app before switching, and save the GitHub token again if needed. Use **Export library** for backups and transfer. Offline music downloads are not implemented.

On desktop, YouTube Music stays hidden behind the player. **Open YouTube Music** provides sign-in and playback prompts. Playback and catalog access require internet. Neither playback path guarantees audio-only network transfers.

macOS playback and integrated iPhone background playback, queue controls, and seeking have been verified. Windows/Linux runtime behavior still needs device testing. Desktop packages have no distribution signing or notarization, so downloaded copies may trigger OS security prompts.

## Contributing and license

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Report vulnerabilities privately through [SECURITY.md](SECURITY.md). Never share cookies, personal libraries, HAR files, or signing files.

TagSet's code is [MIT licensed](LICENSE). [NOTICE](NOTICE) covers bundled dependencies and third-party media; TagSet is not affiliated with YouTube or Google.
