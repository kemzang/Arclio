import {describe, expect, it} from 'vitest'
import {autoSubfolderName} from '@shared/autoSubfolder.js'
import {BUILTIN_DOWNLOAD_PROFILES} from '@shared/downloadProfiles.js'

// A download picked by hand in the wizard is filed next to what the matching
// built-in profile would have downloaded, so the app folder stays sorted by
// kind whichever way the user downloaded it.
describe('autoSubfolderName', () => {
	it('files audio with the Audio only profile', () => {
		const audioOnly = BUILTIN_DOWNLOAD_PROFILES.find(profile => profile.id === 'audio-only')
		expect(autoSubfolderName({kind: 'audio'})).toBe(audioOnly?.subfolder.name)
		expect(autoSubfolderName({kind: 'audio'})).toBe('Audio only')
	})

	it('files subtitle-only downloads in their own folder', () => {
		expect(autoSubfolderName({kind: 'subtitles'})).toBe('Subtitles only')
	})

	it.each([
		['3840x2160', '4K UHD 2160p'],
		['2560x1440', 'QHD 1440p'],
		['1920x1080', 'Full HD 1080p'],
		['1280x720', 'Balanced 720p'],
		['854x480', 'Small file 480p'],
		['1080p', 'Full HD 1080p'],
		['720p', 'Balanced 720p']
	])('files a %s video with the built-in profile of the same height (%s)', (resolution, folder) => {
		expect(autoSubfolderName({kind: 'video', resolution})).toBe(folder)
	})

	it('reads a vertical video by its shorter side, the way it is labelled (Shorts)', () => {
		expect(autoSubfolderName({kind: 'video', resolution: '1080x1920'})).toBe('Full HD 1080p')
	})

	it('names heights no built-in covers after the height itself', () => {
		expect(autoSubfolderName({kind: 'video', resolution: '640x360'})).toBe('360p')
		expect(autoSubfolderName({kind: 'video', resolution: '7680x4320'})).toBe('4320p')
	})

	it('falls back to a generic folder when the resolution is unknown', () => {
		expect(autoSubfolderName({kind: 'video', resolution: ''})).toBe('Videos')
		expect(autoSubfolderName({kind: 'video', resolution: 'unknown'})).toBe('Videos')
	})
})
