# PNG request images

A local DSH Desktop compatibility plugin that converts WebP model-request images
to base64 PNG for OpenAI-compatible gateways that reject WebP.

## What it changes

DSH normally preserves alpha when it re-encodes a large image as WebP. This
plugin decorates the attachment service's final `readImageRequest` boundary and
converts only WebP request versions to PNG. It does not rewrite durable
attachments, user messages, tool results, or session history.
This scope is route-agnostic: every model route using DSH's local attachment
service receives PNG when its stored/request version is WebP.

- PNG and JPEG request images pass through unchanged.
- Alpha is preserved; RGB is converted to sRGB.
- The route's hard `maxImageBytes` limit is enforced by reducing the long edge
  when lossless PNG output is too large.
- `imageTargetBytes` remains a preference; only the hard `maxImageBytes` cap
  forces resizing. PNG is lossless relative to the decoded WebP pixels, not to
  the original upload before WebP encoding.
- Converted results receive a distinct variant id and a FIFO in-memory cache
  bounded to 32 images or 64 MiB, whichever limit is reached first.
- Up to two native PNG conversions run concurrently. Identical in-flight
  variants are shared, the pending queue holds at most 64 distinct conversions, and
  each caller retains its own cancellation signal.
- Disabling or unloading the plugin restores the original attachment method,
  rejects in-flight callers, and prevents stale results from being cached.

Cancellation is cooperative: a caller can be rejected immediately, while the
current native Sharp encode may finish before releasing its concurrency slot.
Queued work is cancelled before it starts.

The conversion cache is keyed by the provider's `variantId`. DSH's local
attachment provider includes the attachment, route dimensions, byte limits, and
transform policy in that ID; a compatible provider must preserve that contract.

## Use

Install this directory as a local DSH bundle and enable it in **Plugins**. No
model or endpoint changes are needed. Attach an image as usual; the model gateway will
receive `data:image/png;base64,...` instead of the rejected WebP form.

The plugin requires DSH Desktop's `@deepseek-ai/dsh-attachment-local` provider
and its installed Sharp runtime. It locates the running Desktop installation
through `DSH_INSTALL_DIR` or Electron's resources path. Arbitrary attachment
providers and non-Desktop profiles are not supported. No codec is downloaded,
and images and conversion caches remain on the local machine.

## Published package

After publishing to npm, install the bundle into a DSH profile:

```sh
dsh plugin --profile <name> add @brainstaff/dsh-image-base64
```

Replace `<name>` with the profile name. For a local checkout, use **Plugins** >
**Add plugin** as described above.

## Verification

Run the pure unit tests with ordinary Node:

```sh
npm test
```

Run the complete suite in the Desktop profile environment:

```sh
npm run test:desktop
```

The Desktop runner uses `DSH_NODE_EXECUTABLE`, or the current Electron executable
when the runner itself is launched by Electron.
