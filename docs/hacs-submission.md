# Releasing and HACS default submission

## Cutting a release

1. `python scripts/bump_version.py X.Y.ZbN` (or `X.Y.Z`) and edit the new
   CHANGELOG.md section. Merge through a pull request. (By hand: set `version`
   in `manifest.json` and add a `## [version] - date` section.)
2. Tag that commit on `main` with the same version and push the tag:
   `git tag vX.Y.ZbN && git push origin vX.Y.ZbN`.
3. The Release workflow checks that the tag, manifest and changelog agree,
   runs the tests, builds the cards and publishes `birdnet_go.zip`. Tags with
   `b` or `rc` become prereleases.

If the workflow fails before the release is created, fix the cause, delete the
tag (`git push origin :vX.Y.ZbN`) and tag again.

HACS offers a beta only to users who have enabled beta versions for this
repository. Releases up to v0.2.0 have no zip asset, so HACS cannot install
them with the current `hacs.json`.

## HACS default repository checklist

Requirements as published at <https://www.hacs.xyz/docs/publish/include/>;
re-read it before submitting. Submit once a stable 1.0.0 is out.

### Repository

- [x] Public on GitHub, not archived, issues enabled
- [x] Description and topics set
- [x] OSI-approved license that GitHub recognises (MIT)
- [x] One integration under `custom_components/`
- [x] `manifest.json` has `domain`, `name`, `version`, `documentation`,
      `issue_tracker` and `codeowners`
- [x] `hacs.json` has `name`
- [x] `custom_components/birdnet_go/brand/icon.png` present
- [ ] README describes 1.0: cards, sign-in, entities, installation and removal
- [ ] Domain `birdnet_go` does not clash with a core integration

### Checks and release

- [ ] HACS Action passes on `main` with no errors and no ignored checks
- [ ] hassfest passes on `main`
- [ ] A full GitHub release (not a prerelease, not only a tag) published after
      both checks passed, with `birdnet_go.zip` attached
- [ ] Installed that release through HACS as a custom repository, upgraded from
      0.2.0, restarted, and saw the cards load

### Submission

- [ ] Submitter is the owner or a major contributor, using a personal account
- [ ] Fork `hacs/default` and branch from `master`
- [ ] Add `whitesidest/birdnet-go-ha` to the `integration` file in alphabetical
      order
- [ ] Open the pull request and fill in the whole template
