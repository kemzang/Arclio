import {autoSubfolderName, type AutoSubfolderMedia} from '@shared/autoSubfolder.js'
import {effectiveOutputDir, isValidSubfolder, joinSubfolder} from '@shared/subfolder.js'
import {resolveVideoResolution} from '../helpers.js'
import type {AppState} from '../types.js'

type SingleDirState = Pick<AppState, 'wizardOutputDir' | 'wizardSubfolderEnabled' | 'wizardSubfolderName' | 'activePreset' | 'selectedVideoFormatId' | 'wizardFormats' | 'settings'>

function sameDir(a: string, b: string | undefined): boolean {
	if (b === undefined) return false
	const strip = (dir: string): string => (dir.length > 1 ? dir.replace(/[/\\]+$/, '') : dir)
	return strip(a) === strip(b)
}

function singleMedia(s: SingleDirState): AutoSubfolderMedia {
	if (s.activePreset === 'subtitle-only') return {kind: 'subtitles'}
	if (s.selectedVideoFormatId === '') return {kind: 'audio'}
	return {kind: 'video', resolution: resolveVideoResolution(s.selectedVideoFormatId, s.wizardFormats, '')}
}

/**
 * The folder a single wizard download is filed into automatically, or null when
 * it is not: the user named their own subfolder, or chose a folder other than
 * the app's download folder (picking Music should land the file in Music).
 */
export function autoSortSubfolder(s: SingleDirState): string | null {
	if (s.wizardSubfolderEnabled && isValidSubfolder(s.wizardSubfolderName)) return null
	if (!sameDir(s.wizardOutputDir, s.settings?.common?.defaultOutputDir)) return null
	return autoSubfolderName(singleMedia(s))
}

// Single source of truth for where a single wizard download lands — used by the
// queue builder (download target) and the save step (what the user is told).
export function resolveSingleDownloadDir(s: SingleDirState): string {
	const auto = autoSortSubfolder(s)
	return auto ? joinSubfolder(s.wizardOutputDir, auto) : effectiveOutputDir(s.wizardOutputDir, s.wizardSubfolderEnabled, s.wizardSubfolderName)
}
