#!/bin/bash
# Use only a dedicated simulator and a fictional, verified reviewer account.
set -euo pipefail
if [[ $# -ne 2 ]]; then
  echo "Usage: bash capture-iphone.sh SIMULATOR_UDID NEW_OUTPUT_DIRECTORY" >&2
  exit 2
fi
device="$1"
output="$2"
[[ -t 0 && -n "$device" && "$device" != "booted" ]] || { echo "Select a specific simulator UDID and run interactively." >&2; exit 2; }
xcrun simctl bootstatus "$device" -b
mkdir "$output"
for name in 01-Record 02-Debrief 03-Search 04-Passage 05-Progress 06-Reflect; do
  printf 'Show %s on the dedicated simulator with fictional data only. Press Return to capture. ' "$name"
  read -r
  target="$output/$name.png"
  xcrun simctl io "$device" screenshot --type=png "$target"
  width="$(sips -g pixelWidth "$target" | awk '/pixelWidth/{print $2}')"
  height="$(sips -g pixelHeight "$target" | awk '/pixelHeight/{print $2}')"
  if [[ "$width" != 1320 || "$height" != 2868 ]]; then
    echo "Captured ${width}x${height}. Use a 1320x2868 iPhone simulator and a new output folder." >&2
    exit 1
  fi
done
echo "Review every file at full size for personal data, clipping, status-bar artifacts and native controls before use."
