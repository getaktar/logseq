# Changelog

## Unreleased

### Changed

- **Several files at once:** three files go up side by side instead of one after another. Links keep the order the files were given in, and files with the same name still get names of their own.
- **Large files are faster:** three parts of a file go up at the same time. When one fails for good, nothing new starts and the upload is given up only after the parts on their way are done.

## 0.1.5

- DOMPurify, which comes with Logseq's plugin library, is 3.5.1 (fixes a SAFE_FOR_TEMPLATES bypass in older versions).

## 0.1.4

### Added

- **A token of its own:** newer Aktar apps can give each plugin its own token, which can be revoked without touching the others. The plugin now takes those tokens (`akt_...`) and names its token by its id when it checks that the app is Aktar, so an app with several tokens proves itself with this one. Older apps ignore the id and work as before.

## 0.1.3

- Destinations from the Aktar app that aren't S3 buckets are labelled as what they are: Custom Uploader, WebDAV or SFTP, and with Aktar for Mac 0.28.0 / Windows and Linux 0.22.0 also FTP, FTPS, SCP, Nextcloud, GitHub, Immich, pCloud, Folder and Imgur.

## 0.1.2

- A file pasted right after a word gets a space before its link, so Logseq shows the image instead of a link with a "!" in front.
- Turning the plugin off, reloading or updating it no longer leaves a stale copy taking pastes and drops until Logseq restarts.

## 0.1.1

- Works on Logseq 2: the plugin no longer stops at start when nothing is saved yet, so its toolbar button and commands show up on a fresh install.

## 0.1.0

First version.

- Paste or drop files into a block: they go to your bucket, with a marker in their place until the link is in.
- `/Upload a file with Aktar` and **Aktar: Upload a file** for files picked from disk.
- Failed uploads are kept on this computer; **Aktar: Retry failed uploads** sends them again.
- Destinations from an Aktar transfer link, entered by hand (checked with a test upload first), or from the Aktar app on this computer.
- Location removed from photos, text sent as UTF-8, path templates with `{graph}` and `{page}`.
- English and Turkish.
