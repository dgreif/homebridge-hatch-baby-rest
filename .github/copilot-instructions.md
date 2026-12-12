# GitHub Actions dependencies

After changing workflow `uses:` references, run `gh actions-lock` with
[`github/gh-actions-lock` v0.5.1](https://github.com/github/gh-actions-lock/tree/v0.5.1)
and commit `.github/workflows/actions.lock` alongside the workflow changes.
The **Verify Actions lockfile** workflow checks coverage and verifies the pinned
commits upstream.
