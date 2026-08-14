# NuGet Download via CFS

A Tampermonkey userscript that rewrites NuGet.org **Download package** links to download through Microsoft's Central Feed Services (CFS).

The script discovers the current `PackageBaseAddress/3.0.0` resource from:

```text
https://packagefeedproxy.microsoft.io/nuget/v3/index.json
```

It does not hard-code the resulting flat-container endpoint.

## Features

- Runs on `https://www.nuget.org/packages/*`
- Finds the existing NuGet **Download package** link
- Discovers the current CFS flat-container endpoint
- Caches the endpoint in `localStorage` for 24 hours
- Confirms the requested package version exists before rewriting the link
- Clears and refreshes a cached endpoint when it returns HTTP 404
- Changes the link text to **Download via CFS**
- Applies a green background with white text
- Logs cache, discovery, rewrite, and error diagnostics to the browser console
- Keeps the original NuGet download link if CFS cannot be confirmed
- Uses native `fetch` with `@grant none`

## Installation

1. Install [Tampermonkey](https://www.tampermonkey.net/) for your browser.
2. Open the [raw userscript](https://raw.githubusercontent.com/Scottj1s/nuget-download-via-cfs/main/nuget-download-via-cfs.user.js).
3. Review the script when Tampermonkey opens its installation page.
4. Select **Install**.
5. Visit any NuGet package page, such as [Newtonsoft.Json](https://www.nuget.org/packages/Newtonsoft.Json).

For local development, open `nuget-download-via-cfs.user.js` in Tampermonkey and save it as a new userscript.

## Usage

Open a NuGet.org package page. After CFS discovery and package validation, the existing download link changes to **Download via CFS**. Selecting it downloads the `.nupkg` from the discovered flat-container URL.

The script derives the package ID and version from NuGet's existing manual download URL and follows the [NuGet PackageBaseAddress resource specification](https://learn.microsoft.com/nuget/api/package-base-address-resource).

## Cache and recovery

The discovered base address and timestamp are stored under:

```text
nuget-cfs-package-base-address
nuget-cfs-package-base-address-time
```

Entries expire after 24 hours. If a cached base address returns HTTP 404 while checking a package, the script removes both entries, rediscovers the service endpoint, and retries once. Other network or server failures do not invalidate the cache.

To force rediscovery manually, remove those keys from NuGet.org local storage in the browser developer tools.

## Diagnostics

Open the browser developer console and filter for:

```text
[NuGet CFS]
```

The script logs cache hits, cache refreshes, endpoint discovery, successful rewrites, and failures. It does not collect or transmit telemetry.

## Screenshots

### Before: the default NuGet download is broken

NuGet.org displays its standard **Download package** link:

![Default NuGet Download package link](screenshots/nuget-default-download-button.png)

In the affected environment, selecting that link results in a failed download:

![Failed default NuGet package download](screenshots/nuget-default-download-failure.png)

### After: the userscript downloads through CFS

The userscript rewrites the link to the discovered CFS flat-container URL. The
same package then downloads successfully:

![Package downloaded successfully through CFS](screenshots/cfs-download-success.png)

The original images and descriptions are available in the
[`screenshots`](screenshots/) folder.

## Development

Requires Node.js for local checks:

```powershell
npm test
npm run check
```

The userscript itself has no runtime dependencies.

## Uninstall

Open the Tampermonkey dashboard, locate **NuGet Download via CFS**, and remove or disable it. The two local storage cache entries may be removed separately from NuGet.org browser storage.

## License

[MIT](LICENSE)
