# Packaging

How releases are built and published: `docs/development.md`, Releases. This
file covers the update signature.

## Update signing

Every release's `latest.json` (the update manifest) can carry a signature,
`latest.json.sig`. Once `packaging/update-key.pub` holds a public key, the app
built from it offers an update only if the release's `latest.json.sig` is a
valid Ed25519 signature of `latest.json` by one of the keys in that file. A
missing or wrong signature refuses the update, and Settings › Updates says why.
The release workflow signs with the private key in the `COSMO_UPDATE_SIGNING_KEY`
secret. Until the file has a key, nothing is signed or checked.

The formats are plain text in hex. Each public key is one line of 64 hex digits
(text after it is a note, `#` lines are comments). The signature is one line of
128 hex digits per signing key. The private key is 64 hex digits. All of it is in
`packaging/update-sign/src/lib.rs`, the tool `cosmo-update-sign`. `SHA256SUMS`
does not list `latest.json.sig`, which is made after it.

### Turning it on (once)

Run these from the repository root, on macOS or Linux. Keep the private key
outside the repository.

1. Generate the key. The command writes the private key to a new file that only
   you can read (0600) and prints the public key line:

   ```sh
   cargo run -q -p cosmo-update-sign -- keygen ~/cosmo-update-signing.key
   ```

2. Add the GitHub secret. Its value is the file's text:

   ```sh
   gh secret set COSMO_UPDATE_SIGNING_KEY < ~/cosmo-update-signing.key
   ```

3. Commit the public key. Add the printed line to `packaging/update-key.pub`,
   below the comments, then commit and push. The next release is signed, and
   every app built from then on refuses unsigned updates. Add the secret first:
   a release whose `update-key.pub` has a key but whose secret is missing stops
   at "Update signing key". Add the secret, then re-run the failed job.

4. Keep a backup of `~/cosmo-update-signing.key` somewhere safe and offline,
   such as a password manager or an encrypted drive. GitHub never shows a
   secret again. Without the key, apps that carry its public key can't take
   updates any more; their users would have to reinstall by hand.

### Other tasks

- **Check a release:**

  ```sh
  gh release download v0.2.0 -p 'latest.json*' -D /tmp/rel
  cargo run -q -p cosmo-update-sign -- verify /tmp/rel/latest.json --keys packaging/update-key.pub
  ```

- **Run `packaging/release-add`:** it rewrites `latest.json`, so it signs it
  again. Name the key file:
  `COSMO_UPDATE_SIGNING_KEY_FILE=~/cosmo-update-signing.key bash packaging/release-add v0.2.0`.

- **Replace the key:** make a new key and add its line beside the old one in
  `update-key.pub`. Set the secret to both keys:
  `cat old.key new.key | gh secret set COSMO_UPDATE_SIGNING_KEY`. Each release
  then carries a signature line for each key, so apps that know either key
  accept it. Remove the old line from `update-key.pub` when you like; apps built
  after that stop trusting the old key. Keep the old key in the secret while apps
  that know only the old key may still be in use. (A leaked key must go from
  both at once.) `sign` stops when none of its keys is in `update-key.pub`.
