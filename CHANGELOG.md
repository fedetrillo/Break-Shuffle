# Changelog

## Unreleased

- **LUNA Builder SDK 3.1.3:** `vendor/luna.global.js` is now the 3.1.3 build (was 3.1.2). The manifest drops the unused `engines` field.

## 0.3.0

- **Consolidate** (on by default): when done, the new track is left as a single clip, with LUNA's own Consolidate.
- New icon.

## 0.2.1

- Fixed: “Create new track” could stop with “copy clip: … did not appear” on some sessions. Slices are now copied with LUNA's insert-clip copy.
- The report says how far the build got.

## 0.2.0

- **Listen**: hear the pattern in a loop before making the track, and keep editing while it plays.
- **Pitch per step**, in semitones, by hand or at random (±2, ±5, ±7, ±12). The tone changes, the length does not: every hit stays in time.
- **Reverse per step**, by hand or at random.
- **Dice on each step** for a random slice.
- Green is the default colour.
- Pitched and reversed steps are rendered exactly as Listen plays them and go in as their own files on the new track.

## 0.1.0

- First version: 8, 16 or 32 steps, slice by grid or by hits, pattern grid with In order, Reverse, Stutter, Random and Shift, result on a new track with short fades, Undo.
