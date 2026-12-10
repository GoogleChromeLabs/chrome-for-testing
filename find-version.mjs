/**
 * Copyright 2023 Google LLC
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

// This script gets active Chrome release version numbers per platform
// from the Chrome VersionHistory API, resolves their Chromium main branch
// revisions from the Chromium Dash API, figures out the most appropriate
// version number to use for bundling with Puppeteer, and prints its download
// URLs + their HTTP status codes.

import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { binaries, checkDownloadsForVersion } from './url-utils.mjs';
import { getMilestone, isOlderVersion } from './is-older-version.mjs';

export const VERSION_HISTORY_PLATFORMS = [
	'win',
	'win64',
	'mac',
	'mac_arm64',
	'linux',
];

export const fetchChannelVersions = async (
	channel,
	{ fetchImpl = fetch } = {},
) => {
	const vhChannel = encodeURIComponent(channel.toLowerCase());
	const versions = new Set();

	const platformVersionsList = await Promise.all(
		VERSION_HISTORY_PLATFORMS.map(async (platform) => {
			const url = new URL(
				`https://versionhistory.googleapis.com/v1/chrome/platforms/${platform}/channels/${vhChannel}/versions/all/releases`,
			);
			// Query only active, pinnable releases with a positive rollout fraction
			// so Early Stable rollouts and A/B control arms are excluded.
			url.searchParams.set('filter', 'endtime=none,pinnable=true,fraction>0');
			const response = await fetchImpl(url);
			if (!response.ok) {
				throw new Error(
					`Failed to fetch ${channel} releases for ${platform} from VersionHistory API: HTTP ${response.status}`,
				);
			}
			const data = await response.json();
			const releases = data.releases ?? [];
			const platformVersions = releases
				.map((release) => release.version)
				.filter(Boolean);
			if (platformVersions.length === 0) {
				throw new Error(
					`VersionHistory API returned no active pinnable ${channel} releases for ${platform}.`,
				);
			}
			return platformVersions;
		}),
	);

	for (const platformVersions of platformVersionsList) {
		for (const version of platformVersions) {
			versions.add(version);
		}
	}

	return versions;
};

export const fetchRevisionForVersion = async (
	version,
	{ fetchImpl = fetch } = {},
) => {
	const url = new URL('https://chromiumdash.appspot.com/fetch_version');
	url.searchParams.set('version', version);
	const response = await fetchImpl(url);
	if (response.status === 404) {
		return null;
	}
	if (!response.ok) {
		throw new Error(
			`Failed to fetch revision for v${version} from ChromiumDash API: HTTP ${response.status}`,
		);
	}
	const data = await response.json();
	const position = data.chromium_main_branch_position;
	if (!Number.isInteger(position) || position <= 0) {
		return null;
	}
	return String(position);
};

export const findVersionForChannel = async (
	channel = 'Stable',
	{
		fetchVersions = fetchChannelVersions,
		fetchRevision = fetchRevisionForVersion,
		checkDownloads = checkDownloadsForVersion,
	} = {},
) => {
	const result = {
		channel,
		version: '0.0.0.0',
		revision: '0',
		ok: false,
		downloads: {},
	};
	for (const binary of binaries) {
		result.downloads[binary] = [];
	}
	console.log(`Checking the ${channel} channel…`);
	const versions = await fetchVersions(channel);
	if (versions.size === 0) {
		throw new Error(`No versions found for the ${channel} channel.`);
	}

	console.log(`Found versions:`, versions);

	const sortedVersions = Array.from(versions).sort((a, b) => {
		if (isOlderVersion(a, b)) return -1;
		if (isOlderVersion(b, a)) return 1;
		return 0;
	});

	// Keep availability fallback within the oldest detected milestone so
	// staged cross-platform rollouts cannot jump ahead to a newer milestone.
	const targetMilestone = getMilestone(sortedVersions[0]);
	const candidateVersions = sortedVersions.filter(
		(version) => getMilestone(version) === targetMilestone,
	);

	let desiredVersion = candidateVersions[0];
	let desiredRevision;
	let checked = null;
	let isVersionOk = false;
	for (const version of candidateVersions) {
		desiredVersion = version;
		desiredRevision = undefined;
		checked = await checkDownloads(version);
		console.log(
			`Checking version ${version}…`,
			checked.isOk ? '\u2705 OK' : '\u274C NOT OK',
		);
		if (checked.isOk) {
			desiredRevision = await fetchRevision(version);
			if (desiredRevision !== null) {
				isVersionOk = true;
				break;
			}
			console.log(
				`Revision not yet available for version ${version}… \u274C NOT OK`,
			);
		}
	}

	if (!isVersionOk && desiredRevision === undefined) {
		desiredRevision = await fetchRevision(desiredVersion);
	}

	console.log(`Recommended version for ${channel} channel:`, desiredVersion);

	result.version = desiredVersion;
	result.revision = desiredRevision ?? '0';

	if (checked) {
		for (const { binary, platform, url, status } of checked.downloads) {
			result.downloads[binary].push({ platform, url, status });
			console.log(url, status);
		}
		result.ok = isVersionOk;
	}

	return result;
};

const main = async () => {
	const allResults = {
		timestamp: new Date().toISOString(),
		ok: false,
		channels: {},
	};
	const channels = ['Stable', 'Beta', 'Dev', 'Canary'];
	let hasFailure = false;
	for (const channel of channels) {
		const result = await findVersionForChannel(channel);
		if (!result.ok) hasFailure = true;
		allResults.channels[channel] = result;
		console.log('');
	}
	allResults.ok = !hasFailure;

	const json = JSON.stringify(allResults, null, '\t');
	await fs.writeFile('./data/dashboard.json', `${json}\n`);
};

if (
	process.argv[1] &&
	pathToFileURL(process.argv[1]).href === import.meta.url
) {
	await main();
}
