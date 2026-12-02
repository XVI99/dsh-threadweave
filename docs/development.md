# Developing ThreadWeave

Use Node.js `>= 22.19.0` and pnpm. The minimum tested DeepSeek Harness version for integration checks is `0.2.2-rc.5`.

## Local checks

From a checkout of [XVI99/dsh-threadweave](https://github.com/XVI99/dsh-threadweave):

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm run build
corepack pnpm test
```

`build` checks JavaScript syntax; it does not generate a separate bundle. The automated tests use Node’s test runner. For a DSH integration check, link the local checkout as shown in the [user guide](en/README.md#install), using a profile without upstream Synapse. Restart DSH and check that the map opens, clicking a historical card locates its question and answer, scrolling loads messages in either direction, and a follow-up or a branch can be sent. For linked cards, verify that the new chat uses both text histories and that unlinking removes only the canvas lines.

## 0.1.0 beta distribution

This beta is for GitHub and local checkout installs, not npm. Run the local checks and verify that the package name is `dsh-threadweave`, the version matches the intended Git tag (for example `0.1.0-beta.2`), and the patch entry ID is `threadweave`. Once the release is pushed to GitHub, verify the [GitHub installation](en/README.md#install) in a separate profile without upstream Synapse.

Keep the [upstream attribution](../README.md#上游与许可--upstream-and-license) and the original [MIT license](../LICENSE). See [Architecture](architecture.md) for runtime and data boundaries.
