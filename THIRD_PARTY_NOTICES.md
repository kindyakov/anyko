# Third-party notices and release checks

The [MPL 2.0 grant](LICENSE) covers original Anyko code. Dependencies, vendored files, datasets and bundled executables retain their own terms. This index identifies review points and does not replace the license files shipped with a release.

- Start with the [Windows inventory](infra/windows/licenses/README.txt). Preserve the bundled [Bun](infra/windows/licenses/bun.txt), [RustFS](infra/windows/licenses/rustfs.txt), [Redis](infra/windows/licenses/redis.txt) and [Windows Redis build](infra/windows/licenses/redis-windows.txt) notices. Confirm the selected Redis terms before distribution.
- Preserve the PostgreSQL server license and [chat UI attribution](packages/ui/src/chat/LICENSE.shadcn.md).
- Check MinerU and its model weights separately against the revisions in the Windows inventory. Review [Python dependencies](infra/mineru/requirements-windows.lock) and retain their distribution metadata.

Before publishing a binary, compare the extracted archive with [bun.lock](bun.lock) and the runtime inventory. Include required notices, the project license and a link to the matching source revision. Recheck when updating dependencies.
