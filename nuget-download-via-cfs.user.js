// ==UserScript==
// @name         NuGet Download via CFS
// @namespace    https://github.com/Scottj1s/nuget-download-via-cfs
// @version      1.0.0
// @description  Rewrite NuGet.org package downloads to use Microsoft Central Feed Services.
// @author       Scottj1s
// @match        https://www.nuget.org/packages/*
// @grant        none
// @run-at       document-idle
// @homepageURL  https://github.com/Scottj1s/nuget-download-via-cfs
// @supportURL   https://github.com/Scottj1s/nuget-download-via-cfs/issues
// @downloadURL  https://raw.githubusercontent.com/Scottj1s/nuget-download-via-cfs/main/nuget-download-via-cfs.user.js
// @updateURL    https://raw.githubusercontent.com/Scottj1s/nuget-download-via-cfs/main/nuget-download-via-cfs.user.js
// ==/UserScript==

(function () {
    'use strict';

    const SERVICE_INDEX =
        'https://packagefeedproxy.microsoft.io/nuget/v3/index.json';
    const PACKAGE_BASE_ADDRESS_TYPE = 'PackageBaseAddress/3.0.0';
    const CACHE_ADDRESS_KEY = 'nuget-cfs-package-base-address';
    const CACHE_TIME_KEY = 'nuget-cfs-package-base-address-time';
    const CACHE_LIFETIME_MS = 24 * 60 * 60 * 1000;
    const LINK_STATE_ATTRIBUTE = 'cfsRewriteState';
    const LOG_PREFIX = '[NuGet CFS]';

    function log(...args) {
        console.log(LOG_PREFIX, ...args);
    }

    function warn(...args) {
        console.warn(LOG_PREFIX, ...args);
    }

    function error(...args) {
        console.error(LOG_PREFIX, ...args);
    }

    function normalizeBaseAddress(address) {
        const url = new URL(address);

        if (url.protocol !== 'https:') {
            throw new Error('PackageBaseAddress must use HTTPS.');
        }

        return url.href.endsWith('/') ? url.href : `${url.href}/`;
    }

    function isCacheCurrent(address, timestamp, now = Date.now()) {
        if (!address || !Number.isFinite(timestamp) || timestamp <= 0) {
            return false;
        }

        const age = now - timestamp;
        return age >= 0 && age < CACHE_LIFETIME_MS;
    }

    function readPackageBaseAddressCache() {
        try {
            const address = localStorage.getItem(CACHE_ADDRESS_KEY);
            const timestamp = Number.parseInt(
                localStorage.getItem(CACHE_TIME_KEY) || '0',
                10
            );

            if (!isCacheCurrent(address, timestamp)) {
                if (address || timestamp) {
                    log('Cached PackageBaseAddress is invalid or expired.');
                }

                return null;
            }

            return normalizeBaseAddress(address);
        } catch (cacheError) {
            warn('Could not read the PackageBaseAddress cache.', cacheError);
            return null;
        }
    }

    function writePackageBaseAddressCache(address) {
        try {
            localStorage.setItem(CACHE_ADDRESS_KEY, address);
            localStorage.setItem(CACHE_TIME_KEY, String(Date.now()));
            log('Cached PackageBaseAddress:', address);
        } catch (cacheError) {
            warn('Could not write the PackageBaseAddress cache.', cacheError);
        }
    }

    function clearPackageBaseAddressCache() {
        try {
            localStorage.removeItem(CACHE_ADDRESS_KEY);
            localStorage.removeItem(CACHE_TIME_KEY);
            log('Cleared cached PackageBaseAddress.');
        } catch (cacheError) {
            warn('Could not clear the PackageBaseAddress cache.', cacheError);
        }
    }

    function resourceHasType(resource, expectedType) {
        const types = Array.isArray(resource?.['@type'])
            ? resource['@type']
            : [resource?.['@type']];

        return types.some(type => String(type || '') === expectedType);
    }

    function findPackageBaseAddress(serviceIndex) {
        const resource = serviceIndex?.resources?.find(item =>
            resourceHasType(item, PACKAGE_BASE_ADDRESS_TYPE)
        );

        if (!resource?.['@id']) {
            throw new Error(
                `The CFS service index did not contain ${PACKAGE_BASE_ADDRESS_TYPE}.`
            );
        }

        return normalizeBaseAddress(resource['@id']);
    }

    async function fetchJson(url) {
        const response = await fetch(url, {
            method: 'GET',
            headers: {
                Accept: 'application/json'
            },
            credentials: 'omit'
        });

        if (!response.ok) {
            const requestError = new Error(
                `Request failed with HTTP ${response.status}: ${url}`
            );
            requestError.status = response.status;
            throw requestError;
        }

        return response.json();
    }

    async function discoverPackageBaseAddress() {
        log('Discovering PackageBaseAddress from the CFS service index.');
        const serviceIndex = await fetchJson(SERVICE_INDEX);
        const address = findPackageBaseAddress(serviceIndex);
        writePackageBaseAddressCache(address);
        return address;
    }

    async function getPackageBaseAddress(forceRefresh = false) {
        if (!forceRefresh) {
            const cachedAddress = readPackageBaseAddressCache();

            if (cachedAddress) {
                log('Using cached PackageBaseAddress:', cachedAddress);
                return {
                    address: cachedAddress,
                    fromCache: true
                };
            }
        }

        return {
            address: await discoverPackageBaseAddress(),
            fromCache: false
        };
    }

    function findDownloadLink(root = document) {
        const preferredLink = root.querySelector(
            'a[data-track="outbound-manual-download"][href*="/api/v2/package/"]'
        );

        if (preferredLink) {
            return preferredLink;
        }

        return Array.from(root.querySelectorAll('a[href]')).find(link =>
            /\/api\/v2\/package\//i.test(link.href)
        ) || null;
    }

    function parsePackageInformation(downloadUrl) {
        let url;

        try {
            url = new URL(downloadUrl, 'https://www.nuget.org/');
        } catch {
            return null;
        }

        const match = url.pathname.match(
            /\/api\/v2\/package\/([^/]+)\/([^/]+)\/?$/i
        );

        if (!match) {
            return null;
        }

        try {
            return {
                id: decodeURIComponent(match[1]).toLowerCase(),
                version: decodeURIComponent(match[2])
                    .split('+', 1)[0]
                    .toLowerCase()
            };
        } catch {
            return null;
        }
    }

    function buildPackageUrl(
        packageBaseAddress,
        packageId,
        packageVersion
    ) {
        const baseAddress = normalizeBaseAddress(packageBaseAddress);
        const encodedId = encodeURIComponent(packageId);
        const encodedVersion = encodeURIComponent(packageVersion);
        const fileName = encodeURIComponent(
            `${packageId}.${packageVersion}.nupkg`
        );

        return (
            `${baseAddress}${encodedId}/${encodedVersion}/${fileName}`
        );
    }

    async function getPackageVersions(packageBaseAddress, packageId) {
        const url =
            `${normalizeBaseAddress(packageBaseAddress)}` +
            `${encodeURIComponent(packageId)}/index.json`;
        const data = await fetchJson(url);

        if (!Array.isArray(data?.versions)) {
            throw new Error(
                'The CFS package version response did not contain a versions array.'
            );
        }

        return data.versions.map(version => String(version).toLowerCase());
    }

    async function resolvePackageDownload(
        packageInformation,
        dependencies = {}
    ) {
        const getAddress =
            dependencies.getPackageBaseAddress || getPackageBaseAddress;
        const getVersions =
            dependencies.getPackageVersions || getPackageVersions;
        const clearCache =
            dependencies.clearPackageBaseAddressCache ||
            clearPackageBaseAddressCache;

        let addressResult = await getAddress(false);
        let versions;

        try {
            versions = await getVersions(
                addressResult.address,
                packageInformation.id
            );
        } catch (validationError) {
            if (
                validationError.status !== 404 ||
                !addressResult.fromCache
            ) {
                throw validationError;
            }

            warn(
                'The cached PackageBaseAddress returned HTTP 404. Refreshing it from CFS.'
            );
            clearCache();
            addressResult = await getAddress(true);
            versions = await getVersions(
                addressResult.address,
                packageInformation.id
            );
        }

        if (!versions.includes(packageInformation.version)) {
            throw new Error(
                `CFS does not contain ${packageInformation.id} ${packageInformation.version}.`
            );
        }

        return buildPackageUrl(
            addressResult.address,
            packageInformation.id,
            packageInformation.version
        );
    }

    function ensureStyles() {
        if (document.getElementById('nuget-cfs-download-styles')) {
            return;
        }

        const style = document.createElement('style');
        style.id = 'nuget-cfs-download-styles';
        style.textContent = `
            .nuget-cfs-download-link {
                background-color: #107c10 !important;
                border: 1px solid #107c10 !important;
                border-radius: 3px !important;
                color: #fff !important;
                display: inline-block !important;
                font-weight: 600 !important;
                padding: 4px 8px !important;
                text-decoration: none !important;
            }

            .nuget-cfs-download-link:hover {
                background-color: #0b5f0b !important;
                border-color: #0b5f0b !important;
                color: #fff !important;
            }

            .nuget-cfs-download-link:focus-visible {
                outline: 3px solid rgba(16, 124, 16, 0.4) !important;
                outline-offset: 2px !important;
            }
        `;
        document.head.appendChild(style);
    }

    function styleDownloadLink(downloadLink) {
        ensureStyles();
        downloadLink.textContent = 'Download via CFS';
        downloadLink.title =
            'Download this package through Microsoft Central Feed Services';
        downloadLink.setAttribute(
            'aria-label',
            'Download package via Microsoft Central Feed Services'
        );
        downloadLink.classList.add('nuget-cfs-download-link');
    }

    async function rewriteDownloadLink() {
        const downloadLink = findDownloadLink();

        if (!downloadLink) {
            log('The NuGet download link is not available yet.');
            return false;
        }

        if (
            downloadLink.dataset[LINK_STATE_ATTRIBUTE] === 'pending' ||
            downloadLink.dataset[LINK_STATE_ATTRIBUTE] === 'complete'
        ) {
            return true;
        }

        const packageInformation =
            parsePackageInformation(downloadLink.href);

        if (!packageInformation) {
            warn(
                'Could not parse the package ID and version from:',
                downloadLink.href
            );
            return false;
        }

        downloadLink.dataset[LINK_STATE_ATTRIBUTE] = 'pending';

        try {
            const downloadUrl = await resolvePackageDownload(
                packageInformation
            );

            downloadLink.href = downloadUrl;
            styleDownloadLink(downloadLink);
            downloadLink.dataset[LINK_STATE_ATTRIBUTE] = 'complete';
            log('Rewrote the package download URL:', downloadUrl);
            return true;
        } catch (rewriteError) {
            delete downloadLink.dataset[LINK_STATE_ATTRIBUTE];
            error(
                'Could not confirm a CFS package URL; keeping the original NuGet download link.',
                rewriteError
            );
            return false;
        }
    }

    async function run() {
        try {
            await rewriteDownloadLink();
        } catch (runError) {
            error('Failed to rewrite the NuGet download link.', runError);
        }
    }

    const testApi = {
        CACHE_LIFETIME_MS,
        buildPackageUrl,
        findDownloadLink,
        findPackageBaseAddress,
        isCacheCurrent,
        parsePackageInformation,
        resolvePackageDownload,
        resourceHasType
    };

    if (globalThis.__NUGET_CFS_TEST__ === true) {
        globalThis.__NUGET_CFS_TEST_API__ = testApi;
        return;
    }

    run();

    const observer = new MutationObserver(() => {
        const downloadLink = findDownloadLink();

        if (
            downloadLink &&
            !downloadLink.dataset[LINK_STATE_ATTRIBUTE]
        ) {
            run();
        }
    });

    observer.observe(document.body, {
        childList: true,
        subtree: true
    });
})();
