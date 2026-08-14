const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const scriptPath = path.join(
    __dirname,
    '..',
    'nuget-download-via-cfs.user.js'
);
const source = fs.readFileSync(scriptPath, 'utf8');
const context = {
    URL,
    console,
    __NUGET_CFS_TEST__: true
};

context.globalThis = context;
vm.createContext(context);
vm.runInContext(source, context, { filename: scriptPath });

const api = context.__NUGET_CFS_TEST_API__;

test('parses package ID and normalized version from the NuGet link', () => {
    assert.deepEqual(
        { ...api.parsePackageInformation(
            'https://www.nuget.org/api/v2/package/Newtonsoft.Json/13.0.4+build'
        ) },
        {
            id: 'newtonsoft.json',
            version: '13.0.4'
        }
    );
});

test('rejects a non-package URL', () => {
    assert.equal(
        api.parsePackageInformation(
            'https://www.nuget.org/packages/Newtonsoft.Json'
        ),
        null
    );
});

test('prefers the tracked manual download link and supports fallback', () => {
    const preferred = { href: 'https://www.nuget.org/api/v2/package/A/1.0.0' };
    const fallback = { href: 'https://www.nuget.org/api/v2/package/B/2.0.0' };

    assert.equal(
        api.findDownloadLink({
            querySelector: () => preferred,
            querySelectorAll: () => [fallback]
        }),
        preferred
    );
    assert.equal(
        api.findDownloadLink({
            querySelector: () => null,
            querySelectorAll: () => [
                { href: 'https://www.nuget.org/packages/A' },
                fallback
            ]
        }),
        fallback
    );
});

test('accepts only the current PackageBaseAddress type', () => {
    assert.equal(
        api.resourceHasType(
            { '@type': ['Other/1.0.0', 'PackageBaseAddress/3.0.0'] },
            'PackageBaseAddress/3.0.0'
        ),
        true
    );
    assert.equal(
        api.resourceHasType(
            { '@type': 'PackageBaseAddress/3.0.0-beta' },
            'PackageBaseAddress/3.0.0'
        ),
        false
    );
});

test('discovers and normalizes the PackageBaseAddress', () => {
    assert.equal(
        api.findPackageBaseAddress({
            resources: [{
                '@id': 'https://feed.example.test/flat2',
                '@type': 'PackageBaseAddress/3.0.0'
            }]
        }),
        'https://feed.example.test/flat2/'
    );
});

test('evaluates the 24-hour cache lifetime', () => {
    const now = 2_000_000_000_000;
    assert.equal(
        api.isCacheCurrent(
            'https://feed.example.test/',
            now - api.CACHE_LIFETIME_MS + 1,
            now
        ),
        true
    );
    assert.equal(
        api.isCacheCurrent(
            'https://feed.example.test/',
            now - api.CACHE_LIFETIME_MS,
            now
        ),
        false
    );
    assert.equal(
        api.isCacheCurrent('https://feed.example.test/', now + 1, now),
        false
    );
});

test('builds the CFS flat-container package URL', () => {
    assert.equal(
        api.buildPackageUrl(
            'https://feed.example.test/flat2',
            'newtonsoft.json',
            '13.0.4'
        ),
        'https://feed.example.test/flat2/newtonsoft.json/13.0.4/newtonsoft.json.13.0.4.nupkg'
    );
});

test('refreshes a cached address once after HTTP 404', async () => {
    const addressCalls = [];
    const versionCalls = [];
    let clearCalls = 0;

    const result = await api.resolvePackageDownload(
        {
            id: 'example.package',
            version: '1.2.3'
        },
        {
            getPackageBaseAddress: async forceRefresh => {
                addressCalls.push(forceRefresh);
                return forceRefresh
                    ? {
                        address: 'https://fresh.example.test/flat2/',
                        fromCache: false
                    }
                    : {
                        address: 'https://stale.example.test/flat2/',
                        fromCache: true
                    };
            },
            getPackageVersions: async address => {
                versionCalls.push(address);

                if (address.includes('stale')) {
                    const requestError = new Error('Not found');
                    requestError.status = 404;
                    throw requestError;
                }

                return ['1.2.3'];
            },
            clearPackageBaseAddressCache: () => {
                clearCalls += 1;
            }
        }
    );

    assert.deepEqual(addressCalls, [false, true]);
    assert.deepEqual(versionCalls, [
        'https://stale.example.test/flat2/',
        'https://fresh.example.test/flat2/'
    ]);
    assert.equal(clearCalls, 1);
    assert.equal(
        result,
        'https://fresh.example.test/flat2/example.package/1.2.3/example.package.1.2.3.nupkg'
    );
});

test('does not clear a fresh address or retry non-404 failures', async () => {
    let clearCalls = 0;
    let addressCalls = 0;

    await assert.rejects(
        api.resolvePackageDownload(
            {
                id: 'example.package',
                version: '1.2.3'
            },
            {
                getPackageBaseAddress: async () => {
                    addressCalls += 1;
                    return {
                        address: 'https://fresh.example.test/flat2/',
                        fromCache: false
                    };
                },
                getPackageVersions: async () => {
                    const requestError = new Error('Unavailable');
                    requestError.status = 503;
                    throw requestError;
                },
                clearPackageBaseAddressCache: () => {
                    clearCalls += 1;
                }
            }
        ),
        /Unavailable/
    );

    assert.equal(addressCalls, 1);
    assert.equal(clearCalls, 0);
});

test('stops after one refresh when the fresh address also returns 404', async () => {
    let addressCalls = 0;
    let versionCalls = 0;
    let clearCalls = 0;

    await assert.rejects(
        api.resolvePackageDownload(
            {
                id: 'missing.package',
                version: '1.0.0'
            },
            {
                getPackageBaseAddress: async forceRefresh => {
                    addressCalls += 1;
                    return {
                        address: forceRefresh
                            ? 'https://fresh.example.test/flat2/'
                            : 'https://stale.example.test/flat2/',
                        fromCache: !forceRefresh
                    };
                },
                getPackageVersions: async () => {
                    versionCalls += 1;
                    const requestError = new Error('Not found');
                    requestError.status = 404;
                    throw requestError;
                },
                clearPackageBaseAddressCache: () => {
                    clearCalls += 1;
                }
            }
        ),
        /Not found/
    );

    assert.equal(addressCalls, 2);
    assert.equal(versionCalls, 2);
    assert.equal(clearCalls, 1);
});

test('rejects a package version missing from CFS', async () => {
    await assert.rejects(
        api.resolvePackageDownload(
            {
                id: 'example.package',
                version: '2.0.0'
            },
            {
                getPackageBaseAddress: async () => ({
                    address: 'https://feed.example.test/flat2/',
                    fromCache: true
                }),
                getPackageVersions: async () => ['1.0.0'],
                clearPackageBaseAddressCache: () => {
                    throw new Error('Cache should not be cleared');
                }
            }
        ),
        /does not contain example\.package 2\.0\.0/
    );
});
