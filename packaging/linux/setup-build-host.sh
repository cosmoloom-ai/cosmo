#!/usr/bin/env bash
# Prepares an Ubuntu 22.04 machine (or WSL distro) to build and pack Cosmo's
# Linux releases for x86_64 and, cross-compiled, aarch64. 22.04 because the
# app links the system glibc: built here it runs on 22.04 and anything newer.
#
#   sudo bash packaging/linux/setup-build-host.sh
#
# What it installs (apt):
#   - the build tools and the libraries the app links, for x86_64;
#   - the aarch64 cross compiler and the same libraries for arm64 (multiarch:
#     arm64 packages come from ports.ubuntu.com, the others stay as they are);
#   - qemu-user-static, so the AppImage tools (arm64 programs) run on x86_64.
# Rust, Zig, cargo-packager and cargo-about are per user, not here
# (docs/development.md, Build).
set -euo pipefail

[[ $(id -u) == 0 ]] || { echo "run with sudo" >&2; exit 1; }
. /etc/os-release
[[ ${VERSION_ID:-} == 22.04 ]] || { echo "this is for Ubuntu 22.04 (found ${PRETTY_NAME:-unknown})" >&2; exit 1; }
[[ $(dpkg --print-architecture) == amd64 ]] || { echo "this is for an x86_64 machine" >&2; exit 1; }

libs=(libxcb1-dev libx11-xcb-dev libxkbcommon-dev libxkbcommon-x11-dev libwayland-dev libvulkan-dev
  libfontconfig-dev libfreetype-dev libdbus-1-dev)

# --- arm64 packages from ports.ubuntu.com ------------------------------------
# The default mirrors carry amd64 (and i386) only: pin them to those, and get
# arm64 from the ports archive. Done once (the marker comment).
list=/etc/apt/sources.list
if ! grep -q "cosmo: arm64 from ports" "$list"; then
  cp "$list" "$list.before-cosmo"
  sed -i -E 's/^deb (http|https|mirror)/deb [arch=amd64,i386] \1/' "$list"
  {
    echo ""
    echo "# cosmo: arm64 from ports.ubuntu.com (packaging/linux/setup-build-host.sh)"
    for suite in jammy jammy-updates jammy-security; do
      echo "deb [arch=arm64] http://ports.ubuntu.com/ubuntu-ports $suite main restricted universe multiverse"
    done
  } >> "$list"
fi
dpkg --add-architecture arm64

apt-get update
apt-get install -y --no-install-recommends \
  build-essential pkg-config curl git ca-certificates file binutils xz-utils unzip \
  "${libs[@]}" \
  gcc-aarch64-linux-gnu g++-aarch64-linux-gnu binutils-aarch64-linux-gnu \
  qemu-user-static binfmt-support
apt-get install -y --no-install-recommends "${libs[@]/%/:arm64}"

# qemu-user-static registers its binfmt handlers on install; make sure they
# are on (WSL starts without systemd units sometimes).
update-binfmts --enable qemu-aarch64 2>/dev/null || true

echo
echo "Done. Next, as your own user: Rust, Zig 0.16 and the packers (docs/development.md, Build)."
