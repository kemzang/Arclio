import {BUILTIN_DOWNLOAD_PROFILES} from './downloadProfiles.js'

/** What a hand-picked (wizard) download actually writes, as far as filing it goes. */
export type AutoSubfolderMedia = {kind: 'audio'} | {kind: 'subtitles'} | {kind: 'video'; resolution: string}

// Folder names, not UI copy: like the built-in profile folders they sit beside,
// they stay the same whatever language the app is shown in.
const SUBTITLES_FOLDER = 'Subtitles only'
const UNKNOWN_VIDEO_FOLDER = 'Videos'

function builtinFolder(id: string): string | undefined {
	return BUILTIN_DOWNLOAD_PROFILES.find(profile => profile.id === id)?.subfolder.name
}

// "1920x1080" (yt-dlp's `resolution`) or "1080p" (its `format_note` fallback).
// A video is labelled by its shorter side, so a 1080x1920 Short reads as 1080p.
function videoHeight(resolution: string): number | null {
	const dims = /^(\d+)x(\d+)$/i.exec(resolution.trim())
	if (dims) return Math.min(Number(dims[1]), Number(dims[2]))
	const labelled = /^(\d+)p$/i.exec(resolution.trim())
	return labelled ? Number(labelled[1]) : null
}

function videoFolder(resolution: string): string {
	const height = videoHeight(resolution)
	if (height === null || height <= 0) return UNKNOWN_VIDEO_FOLDER
	const sameHeightBuiltin = BUILTIN_DOWNLOAD_PROFILES.find(profile => profile.media.kind === 'video-audio' && profile.media.codec === 'best' && profile.media.tiers.length === 1 && profile.media.tiers[0] === String(height))
	return sameHeightBuiltin?.subfolder.name ?? `${height}p`
}

/**
 * The folder a hand-picked download is filed into inside the app's download
 * folder: the one the matching built-in profile uses, so a library stays sorted
 * by kind however each item was downloaded.
 */
export function autoSubfolderName(media: AutoSubfolderMedia): string {
	switch (media.kind) {
		case 'audio':
			return builtinFolder('audio-only') ?? 'Audio only'
		case 'subtitles':
			return SUBTITLES_FOLDER
		case 'video':
			return videoFolder(media.resolution)
	}
}
