# Installation

AutumnMark+ publishes installers for **Windows x64** and **macOS on Apple Silicon** on [GitHub releases](https://github.com/small32/Autumnmark/releases/latest).

## Windows

| Artifact                                 | When to choose                                                                                                   |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `autumnmark-win-x64-<version>-setup.exe` | NSIS installer. Pick an installation directory and create Start Menu and Desktop shortcuts.                      |
| `autumnmark-win-x64-<version>.zip`       | Extract the zip and run `AutumnMark+.exe`. See [Portable mode](PORTABLE.md) to keep your data alongside the app. |

After installing, AutumnMark+ registers itself as a handler for `.md`, `.markdown`, `.mmd`, `.mdown`, `.mdtxt` and `.mdtext` files.

## macOS

The current application requires macOS 13 (Ventura) or later; see [supported platforms](FAQ.md#what-are-the-supported-platforms).

| Artifact                             | When to choose                    |
| ------------------------------------ | --------------------------------- |
| `autumnmark-mac-arm64-<version>.dmg` | Apple Silicon installer.          |
| `autumnmark-mac-arm64-<version>.zip` | Plain zip alternative to the DMG. |

Open the DMG and drag AutumnMark+ into your **Applications** folder. The packaging configuration sets `mac.notarize: false`, so macOS may block the first launch. If macOS blocks the app, review the system's security prompt before proceeding.

## Verify the download

All artifacts are listed with their SHA-256 in `SHA256SUMS.txt`. Verify with:

```sh
# With GNU coreutils
sha256sum -c SHA256SUMS.txt --ignore-missing
```

On macOS, use `shasum -a 256 <downloaded-file>` and compare its output with the matching entry in `SHA256SUMS.txt`.

## Build from source

If you'd rather build from source — for example to track `develop`, to run on an architecture we don't publish a binary for, or to contribute — see the [Build instructions](../dev/BUILD.md) in the developer docs. A minimal recap:

```sh
git clone https://github.com/small32/Autumnmark.git
cd Autumnmark
pnpm install
pnpm run build:win:x64
```

This example packages Windows x64. For Apple Silicon, use the `build:mac:arm64` script. Installers land in the repository's `dist/` folder; `pnpm run build` alone only compiles the application.

## Updating

Use the application's **Check for Updates** action to look for an update. If one is available, AutumnMark+ asks whether to download and install it. Downloading starts after confirmation and the application quits when you apply the update. Save your work before accepting.

You can also download a newer package from the releases page and install or extract it using the instructions above.

## Uninstall

| Platform | How                                    |
| -------- | -------------------------------------- |
| Windows  | Uninstall from **Settings → Apps**.    |
| macOS    | Drag **AutumnMark+.app** to the Trash. |

To also remove AutumnMark+'s user data, delete its [application data directory](APPLICATION_DATA_DIRECTORY.md).
