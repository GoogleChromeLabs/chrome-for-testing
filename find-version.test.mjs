/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the “License”);
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an “AS IS” BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
	VERSION_HISTORY_PLATFORMS,
	fetchChannelVersions,
	fetchRevisionForVersion,
	findVersionForChannel,
} from './find-version.mjs';
import { getMilestone } from './is-older-version.mjs';

const makeDownloadsResult = (version, isOk) => {
	const status = isOk ? 200 : 404;
	return {
		isOk,
		downloads: [
			{
				binary: 'chrome',
				platform: 'linux64',
				url: `https://storage.googleapis.com/chrome-for-testing-public/${version}/linux64/chrome-linux64.zip`,
				status,
			},
		],
	};
};

test('getMilestone extracts the major version number', () => {
	assert.equal(getMilestone('159.0.8154.58'), '159');
	assert.equal(getMilestone('160.0.8195.19'), '160');
	assert.throws(() => getMilestone('invalid'), /Invalid version number/);
});

test('fetchChannelVersions queries active pinnable releases for all platforms', async () => {
	const requestedUrls = [];
	const platformToVersion = {
		win: '159.0.8154.59',
		win64: '159.0.8154.59',
		mac: '159.0.8154.59',
		mac_arm64: '159.0.8154.59',
		linux: '159.0.8154.58',
	};

	const fetchImpl = async (url) => {
		const urlString = String(url);
		requestedUrls.push(urlString);
		const match = urlString.match(/\/platforms\/([^/]+)\/channels\/([^/]+)\//);
		assert.ok(match);
		const [, platform, channel] = match;
		assert.equal(channel, 'stable');
		assert.equal(
			new URL(urlString).searchParams.get('filter'),
			'endtime=none,pinnable=true,fraction>0',
		);
		return {
			ok: true,
			status: 200,
			json: async () => ({
				releases: [{ version: platformToVersion[platform] }],
			}),
		};
	};

	const versions = await fetchChannelVersions('Stable', { fetchImpl });
	assert.equal(requestedUrls.length, VERSION_HISTORY_PLATFORMS.length);
	assert.deepEqual(versions, new Set(['159.0.8154.58', '159.0.8154.59']));
});

test('fetchChannelVersions fails closed when a platform returns no releases', async () => {
	const fetchImpl = async (url) => {
		const isLinux = String(url).includes('/platforms/linux/');
		return {
			ok: true,
			status: 200,
			json: async () => ({
				releases: isLinux ? [] : [{ version: '160.0.8195.50' }],
			}),
		};
	};

	await assert.rejects(
		() => fetchChannelVersions('Stable', { fetchImpl }),
		/no active pinnable Stable releases for linux/,
	);
});

test('fetchChannelVersions fails closed on HTTP errors', async () => {
	const fetchImpl = async (url) => {
		const isMac = String(url).includes('/platforms/mac/');
		return {
			ok: !isMac,
			status: isMac ? 503 : 200,
			json: async () => ({
				releases: [{ version: '159.0.8154.59' }],
			}),
		};
	};

	await assert.rejects(
		() => fetchChannelVersions('Stable', { fetchImpl }),
		/HTTP 503/,
	);
});

test('fetchRevisionForVersion returns revision string, null on 404, and throws on 5xx', async () => {
	const okRevision = await fetchRevisionForVersion('159.0.8154.59', {
		fetchImpl: async (url) => {
			assert.equal(
				String(url),
				'https://chromiumdash.appspot.com/fetch_version?version=159.0.8154.59',
			);
			return {
				ok: true,
				status: 200,
				json: async () => ({ chromium_main_branch_position: 1739869 }),
			};
		},
	});
	assert.equal(okRevision, '1739869');

	const missingRevision = await fetchRevisionForVersion('161.0.9999.0', {
		fetchImpl: async () => ({
			ok: false,
			status: 404,
			json: async () => ({ error: 'Not found' }),
		}),
	});
	assert.equal(missingRevision, null);

	await assert.rejects(
		() =>
			fetchRevisionForVersion('159.0.8154.59', {
				fetchImpl: async () => ({
					ok: false,
					status: 500,
					json: async () => ({ error: 'Internal error' }),
				}),
			}),
		/HTTP 500/,
	);
});

test('findVersionForChannel falls back within the same milestone for A/B builds', async () => {
	const checkedVersions = [];
	const result = await findVersionForChannel('Stable', {
		fetchVersions: async () => new Set(['159.0.8154.59', '159.0.8154.58']),
		checkDownloads: async (version) => {
			checkedVersions.push(version);
			return makeDownloadsResult(version, version === '159.0.8154.59');
		},
		fetchRevision: async () => '1739869',
	});

	assert.deepEqual(checkedVersions, ['159.0.8154.58', '159.0.8154.59']);
	assert.equal(result.version, '159.0.8154.59');
	assert.equal(result.revision, '1739869');
	assert.equal(result.ok, true);
});

test('findVersionForChannel never crosses milestones when the oldest build fails', async () => {
	const checkedVersions = [];
	const result = await findVersionForChannel('Stable', {
		fetchVersions: async () => new Set(['160.0.8195.19', '159.0.8154.58']),
		checkDownloads: async (version) => {
			checkedVersions.push(version);
			return makeDownloadsResult(version, version === '160.0.8195.19');
		},
		fetchRevision: async (version) =>
			version === '159.0.8154.58' ? '1739869' : '1758256',
	});

	assert.deepEqual(checkedVersions, ['159.0.8154.58']);
	assert.equal(result.version, '159.0.8154.58');
	assert.equal(result.revision, '1739869');
	assert.equal(result.ok, false);
	assert.equal(result.downloads.chrome[0].status, 404);
});

test('findVersionForChannel keeps downloads synchronized when all same-milestone builds fail', async () => {
	const checkedVersions = [];
	const result = await findVersionForChannel('Stable', {
		fetchVersions: async () =>
			new Set(['154.0.8037.97', '154.0.8037.98', '155.0.8059.39']),
		checkDownloads: async (version) => {
			checkedVersions.push(version);
			return makeDownloadsResult(version, false);
		},
		fetchRevision: async () => '1689415',
	});

	assert.deepEqual(checkedVersions, ['154.0.8037.97', '154.0.8037.98']);
	assert.equal(result.version, '154.0.8037.98');
	assert.equal(result.revision, '1689415');
	assert.equal(result.ok, false);
	assert.match(result.downloads.chrome[0].url, /\/154\.0\.8037\.98\//);
});

test('findVersionForChannel treats missing revision as not ok and avoids duplicate lookups', async () => {
	let revisionCalls = 0;
	const result = await findVersionForChannel('Canary', {
		fetchVersions: async () => new Set(['161.0.8212.0']),
		checkDownloads: async (version) => makeDownloadsResult(version, true),
		fetchRevision: async () => {
			revisionCalls += 1;
			return null;
		},
	});

	assert.equal(revisionCalls, 1);
	assert.equal(result.version, '161.0.8212.0');
	assert.equal(result.revision, '0');
	assert.equal(result.ok, false);
});
