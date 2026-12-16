import {render, screen} from '@testing-library/react'
import {beforeEach, describe, expect, it} from 'vitest'
import {StepFolderConfirm} from '@renderer/components/wizard/StepFolderConfirm.js'
import {useAppStore} from '@renderer/store/useAppStore.js'
import type {FormatOption} from '@shared/types.js'
import {buildMockAppApi} from '../shared/mockAppApi.js'
import {buildAppSettings} from '../shared/settingsFixtures.js'

const FORMATS: FormatOption[] = [
	{formatId: '137', label: '1080p', ext: 'mp4', resolution: '1920x1080', fps: 30, isVideoOnly: true, isAudioOnly: false},
	{formatId: '251', label: 'opus', ext: 'webm', resolution: 'audio only', isVideoOnly: false, isAudioOnly: true, abr: 160}
]

// The save step must say where a file is going: with the subfolder switch off,
// a single download into the app folder is filed automatically, so the screen
// names that folder instead of implying the file lands loose.
function seed(overrides: Partial<ReturnType<typeof useAppStore.getState>> = {}): void {
	useAppStore.setState({settings: buildAppSettings({defaultOutputDir: '/home/user/Downloads/Arclio'}), wizardMode: 'single', wizardOutputDir: '/home/user/Downloads/Arclio', wizardSubfolderEnabled: false, wizardSubfolderName: '', wizardFormats: FORMATS, selectedVideoFormatId: '137', activePreset: null, ...overrides})
}

describe('wizard save step — automatic sorting hint', () => {
	beforeEach(() => {
		Object.defineProperty(window, 'appApi', {value: buildMockAppApi(), writable: true, configurable: true})
	})

	it('names the folder a hand-picked video is filed into', () => {
		seed()
		render(<StepFolderConfirm />)

		expect(screen.getByTestId('folder-auto-sorted')).toHaveTextContent('Full HD 1080p')
	})

	it('names the Audio only folder for an audio-only pick', () => {
		seed({selectedVideoFormatId: '', activePreset: 'audio-only'})
		render(<StepFolderConfirm />)

		expect(screen.getByTestId('folder-auto-sorted')).toHaveTextContent('Audio only')
	})

	it('stays silent once the user names their own subfolder', () => {
		seed({wizardSubfolderEnabled: true, wizardSubfolderName: 'Lectures'})
		render(<StepFolderConfirm />)

		expect(screen.queryByTestId('folder-auto-sorted')).not.toBeInTheDocument()
	})

	it('stays silent when saving somewhere other than the app folder', () => {
		seed({wizardOutputDir: '/home/user/Music'})
		render(<StepFolderConfirm />)

		expect(screen.queryByTestId('folder-auto-sorted')).not.toBeInTheDocument()
	})

	it('stays silent for a playlist, which keeps its own folder rules', () => {
		seed({wizardMode: 'playlist'})
		render(<StepFolderConfirm />)

		expect(screen.queryByTestId('folder-auto-sorted')).not.toBeInTheDocument()
	})
})
