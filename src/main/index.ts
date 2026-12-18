import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {spawn} from 'node:child_process'
import {app, BrowserWindow, dialog, nativeTheme} from 'electron'

// Electron 42+ defaults to native Wayland on Linux. Several Wayland sessions
// (VMware guests, snap-confined shells, older Mesa stacks) crash with SIGSEGV
// during the first BrowserWindow construction. Relaunch under X11/XWayland
// before any window is created.
//
// True on this process for the rest of its lifetime once a relaunch has been
// triggered. `hasSingleInstanceLock` gating further down checks this so the
// `whenReady().then(...)` chain never runs here — that is what actually makes
// window creation impossible during a relaunch, not the timing of app.exit().
let relaunchInFlight = false

if (process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland' && (app.isPackaged || process.env.ARCLIO_FORCE_WAYLAND_RELAUNCH === '1') && !process.argv.includes('--ozone-platform=x11')) {
	relaunchInFlight = true
	// Deliberately not app.relaunch(): on Linux it hands off to Electron's own
	// `--type=relauncher` helper process, which execs stdio:'ignore' with no
	// way for us to observe failures. On a system where AppImage execution is
	// intercepted (e.g. AppImageLauncher's binfmt handler — common on desktop
	// Linux), that hop silently drops the relaunch: the helper's exec of the
	// AppImage never surfaces a window and leaves nothing to debug, which
	// reads as "the app opens then instantly closes". Spawning the real
	// executable ourselves is the same thing that works when this exact
	// command is run directly from a shell, with a stdio we can still see if
	// something goes wrong. process.env.APPIMAGE is the real .AppImage file
	// path (always set by the AppImage runtime) — process.execPath instead
	// points inside this process's own FUSE mount, which disappears once this
	// process exits.
	const target = process.env.APPIMAGE ?? process.execPath
	spawn(target, ['--ozone-platform=x11', ...process.argv.slice(1)], {detached: true, stdio: 'ignore'}).unref()
	// Window creation is already blocked by `relaunchInFlight` above, so
	// nothing downstream depends on exiting *before* whenReady fires anymore.
	// That frees this from needing an immediate exit: a short delay gives the
	// spawned child (and, on systems that intercept AppImage execution, that
	// layer too) time to actually start from the file on disk before this
	// process's own FUSE mount disappears out from under it.
	setTimeout(() => app.exit(0), 500)
}

// VMware / broken GPU drivers: GPU process segfaults (exit_code=139) on both
// Wayland and X11 in dev environments. Disable GPU entirely to prevent silent
// crashes. Packaged builds keep GPU enabled for normal hardware.
if (process.platform === 'linux' && !app.isPackaged && !process.argv.includes('--disable-gpu')) {
	app.commandLine.appendSwitch('disable-gpu')
}
import log from 'electron-log/main.js'
import {IPC_CHANNELS} from '@shared/ipc.js'
import type {GraphicsPolicy} from '@shared/types.js'
import {TrayManager} from '@main/services/TrayManager.js'
import {mainT, pluralKey} from '@main/i18n.js'
import {pickLanguage} from '@shared/i18n/index.js'
import {registerIpcHandlers} from '@main/ipc/registerIpcHandlers.js'
import {registerUpdaterHandlers} from '@main/ipc/registerUpdaterHandlers.js'
import {setupAnalytics, setAnalyticsEnabled, trackCrashDetectedOncePerSession, trackMain} from '@main/services/analytics.js'
import {detectInstallChannel} from '@main/installChannel.js'
import {BinaryManager} from '@main/services/BinaryManager.js'
import {buildGraphicsPolicy} from '@main/services/GraphicsPolicy.js'
import {DownloadService} from '@main/services/DownloadService.js'
import {QueueService} from '@main/services/QueueService.js'
import {ProbeService} from '@main/services/ProbeService.js'
import {ProbeInfoJsonCache} from '@main/services/ProbeInfoJsonCache.js'
import {TokenService} from '@main/services/TokenService.js'
import {YtDlp} from '@main/services/YtDlp.js'
import {RecentJobsStore} from '@main/stores/RecentJobsStore.js'
import {SettingsStore} from '@main/stores/SettingsStore.js'
import {QueueStore} from '@main/stores/QueueStore.js'
import {PlaylistManifestStore} from '@main/stores/PlaylistManifestStore.js'
import {writePlaylistM3u} from '@main/services/playlistM3u.js'
import {ClipboardWatcher, watcherWindowFromBrowserWindow} from '@main/services/ClipboardWatcher.js'
import {LibraryImporter} from '@main/services/LibraryImporter.js'
import {MetadataService} from '@main/services/MetadataService.js'
import {getLibraryDb, closeLibraryDb} from '@main/db/connection.js'
import {HiddenWindowTokenProvider} from '@main/token/providers/HiddenWindowTokenProvider.js'
import {MockTokenProvider} from '@main/token/providers/MockTokenProvider.js'
import {APP_DOWNLOAD_FOLDER_NAME, defaultAppSettings, WINDOW_MIN_WIDTH, WINDOW_MIN_HEIGHT, WINDOW_DEFAULT_WIDTH, WINDOW_DEFAULT_HEIGHT} from '@shared/constants.js'
import {readSmokeUrl, runSmokeMode} from '@main/smoke.js'
import {readRuntimeSmokeEnabled, runRuntimeSmokeMode, exitWithCode} from '@main/runtimeSmoke.js'
import {cancelQueueBeforeExit, finishShutdown} from '@main/shutdown.js'
import {decideCloseAction, decideRendererCrashAction} from '@main/windowLifecycle.js'
import {resolveMainWindowBackgroundColor} from '@main/windowPresentation.js'
import {registerPreloadDiagnostics, resolveMainWindowPreloadPath} from '@main/preloadDiagnostics.js'
import {resolveE2eHarnessMode} from '@main/e2eHarness.js'
import contextMenu from 'electron-context-menu'
import windowStateKeeper from 'electron-window-state'

log.initialize()

// Catch fatal main-process errors that would otherwise crash silently before
// any window appears — without these, pre-ready bugs leave no diagnostic trail.
process.on('uncaughtException', err => {
	log.error('uncaughtException', err)
})
process.on('unhandledRejection', reason => {
	log.error('unhandledRejection', reason)
})

// Log platform identity at top-level (NOT inside whenReady) so a pre-ready
// hang still produces a log line we can read in bug reports.
log.info('boot', {platform: process.platform, arch: process.arch, release: os.release(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, argv: process.argv.slice(1)})

const isMockBackend = process.env.MOCK_BACKEND === '1'
const e2eMode = resolveE2eHarnessMode(process.env, {isPackaged: app.isPackaged})
const gpuMode = process.env.ARCLIO_GPU_MODE

for (const commandLineSwitch of e2eMode.commandLineSwitches) {
	app.commandLine.appendSwitch(commandLineSwitch)
}

function appendChromiumSwitch(rawSwitch: string): void {
	const [name, ...valueParts] = rawSwitch.split('=')
	const value = valueParts.join('=')
	app.commandLine.appendSwitch(name, value || undefined)
}

if (gpuMode === 'force') {
	for (const commandLineSwitch of ['ignore-gpu-blocklist', 'enable-gpu-rasterization']) {
		appendChromiumSwitch(commandLineSwitch)
	}
	log.info('gpu mode applied', {mode: gpuMode, switches: ['ignore-gpu-blocklist', 'enable-gpu-rasterization']})
} else if (gpuMode === 'swiftshader') {
	const switches = ['ignore-gpu-blocklist', 'enable-unsafe-swiftshader', 'use-angle=swiftshader']
	for (const commandLineSwitch of switches) {
		appendChromiumSwitch(commandLineSwitch)
	}
	log.info('gpu mode applied', {mode: gpuMode, switches})
} else if (gpuMode === 'software') {
	app.disableHardwareAcceleration()
	log.info('gpu mode applied', {mode: gpuMode})
} else if (gpuMode === 'disabled') {
	app.disableHardwareAcceleration()
	for (const commandLineSwitch of ['disable-gpu', 'disable-gpu-compositing', 'in-process-gpu', 'no-sandbox']) {
		appendChromiumSwitch(commandLineSwitch)
	}
	log.info('gpu mode applied', {mode: gpuMode, switches: ['disable-gpu', 'disable-gpu-compositing', 'in-process-gpu', 'no-sandbox']})
} else if (gpuMode && gpuMode !== 'auto') {
	log.warn('unknown ARCLIO_GPU_MODE ignored', {value: gpuMode})
}

if (process.env.ELECTRON_USER_DATA) {
	app.setPath('userData', process.env.ELECTRON_USER_DATA)
}

// Pre-flight runtime args. Lets users recover from GPU/driver hangs that prevent
// the window from ever appearing — they edit argv.json by hand, no UI needed.
// Mirrors VS Code's `argv.json` pattern.
try {
	const argvPath = path.join(app.getPath('userData'), 'argv.json')
	if (fs.existsSync(argvPath)) {
		const raw = fs.readFileSync(argvPath, 'utf8')
		const cfg = JSON.parse(raw) as {'disable-hardware-acceleration'?: boolean}
		if (cfg['disable-hardware-acceleration']) {
			if (gpuMode === 'force' || gpuMode === 'swiftshader') {
				log.info('argv.json hardware acceleration disable ignored because ARCLIO_GPU_MODE overrides it', {mode: gpuMode})
			} else {
				app.disableHardwareAcceleration()
				log.info('argv.json applied', {'disable-hardware-acceleration': true})
			}
		}
	}
} catch (err) {
	log.warn('argv.json read failed', err)
}

// Sandbox every BrowserWindow without per-window opt-in. Matches vscode +
// element-desktop. Must run before BrowserWindow construction; safe to call
// pre-`whenReady`. contextIsolation + nodeIntegration:false stay declared on
// each BrowserWindow because they're orthogonal guarantees that
// app.enableSandbox() does not subsume.
app.enableSandbox()

const hasSingleInstanceLock = !relaunchInFlight && app.requestSingleInstanceLock()

if (!hasSingleInstanceLock && !relaunchInFlight) {
	app.quit()
}

function waitForInitialGpuInfoUpdate(timeoutMs: number): Promise<boolean> {
	return new Promise(resolve => {
		let settled = false
		const finish = (updated: boolean): void => {
			if (settled) return
			settled = true
			clearTimeout(timeout)
			app.removeListener('gpu-info-update', onUpdate)
			resolve(updated)
		}
		const onUpdate = (): void => finish(true)
		const timeout = setTimeout(() => finish(false), timeoutMs)
		app.once('gpu-info-update', onUpdate)
	})
}

const initialGpuInfoUpdatePromise = hasSingleInstanceLock ? waitForInitialGpuInfoUpdate(2_500) : Promise.resolve(false)

function createMainWindow(backgroundColor: string): BrowserWindow {
	const winState = windowStateKeeper({defaultWidth: WINDOW_DEFAULT_WIDTH, defaultHeight: WINDOW_DEFAULT_HEIGHT})
	const preloadPath = resolveMainWindowPreloadPath(import.meta.dirname)

	const window = new BrowserWindow({x: winState.x, y: winState.y, width: winState.width, height: winState.height, minWidth: WINDOW_MIN_WIDTH, minHeight: WINDOW_MIN_HEIGHT, title: 'Arclio', frame: true, backgroundColor, webPreferences: {preload: preloadPath, contextIsolation: true, nodeIntegration: false}})

	registerPreloadDiagnostics(window, preloadPath)
	winState.manage(window)

	window.on('maximize', () => window.webContents.send(IPC_CHANNELS.windowMaximizedChange, true))
	window.on('unmaximize', () => window.webContents.send(IPC_CHANNELS.windowMaximizedChange, false))

	window.webContents.setWindowOpenHandler(() => ({action: 'deny'}))
	window.webContents.on('will-navigate', event => {
		event.preventDefault()
	})

	if (process.env.ELECTRON_RENDERER_URL) {
		const rendererUrl = new URL(process.env.ELECTRON_RENDERER_URL)
		void window.loadURL(rendererUrl.toString())
	} else {
		void window.loadFile(path.join(import.meta.dirname, '../renderer/index.html'))
	}

	return window
}

if (hasSingleInstanceLock) {
	void app.whenReady().then(async () => {
		const userDataPath = app.getPath('userData')
		log.transports.file.resolvePathFn = () => path.join(userDataPath, 'logs', 'main.log')
		log.info('Session started')
		let graphicsPolicyPromise: Promise<GraphicsPolicy> | null = null
		const graphicsPolicyProvider = async (): Promise<GraphicsPolicy> => {
			graphicsPolicyPromise ??= (async () => {
				const gpuInfoUpdated = await initialGpuInfoUpdatePromise
				const gpuFeatureStatus: Partial<Record<string, string>> = {}
				for (const [feature, status] of Object.entries(app.getGPUFeatureStatus())) {
					if (typeof status === 'string') gpuFeatureStatus[feature] = status
				}
				log.info('gpu features', {gpuInfoUpdated, status: gpuFeatureStatus})
				let gpuInfo: unknown
				try {
					gpuInfo = await app.getGPUInfo('basic')
					log.info('gpu info', gpuInfo)
				} catch (err: unknown) {
					log.warn('gpu info failed', err)
					gpuInfo = undefined
				}
				const policy = buildGraphicsPolicy({isPackaged: app.isPackaged, env: process.env, featureStatus: gpuFeatureStatus, featureStatusUsable: gpuInfoUpdated, gpuInfo, gpuInfoUnavailable: gpuInfo === undefined})
				log.info('graphics policy', policy)
				return policy
			})()
			return graphicsPolicyPromise
		}

		const osDownloadsDir = app.getPath('downloads')
		const baseSettings = defaultAppSettings(path.join(osDownloadsDir, APP_DOWNLOAD_FOLDER_NAME))
		const settingsStore = new SettingsStore(userDataPath, e2eMode.applyAppSettingsDefaults(baseSettings), {osDownloadsDir})
		let initialSettings = await settingsStore.get()
		const e2eShouldDisableClipboardWatch = e2eMode.enabled && !e2eMode.allowClipboardWatch && initialSettings.common.clipboardWatchEnabled
		if (e2eMode.enabled && (e2eShouldDisableClipboardWatch || initialSettings.common.analyticsEnabled !== false)) {
			initialSettings = await settingsStore.update({common: {clipboardWatchEnabled: e2eMode.allowClipboardWatch ? initialSettings.common.clipboardWatchEnabled : false, analyticsEnabled: false}})
		}
		// installId is stamped lazily by SettingsStore on first launch — guaranteed
		// present after `get()`. Empty string fallback keeps TS happy without
		// weakening the type elsewhere.
		const installId = initialSettings.common.installId ?? ''
		const isDev = !!process.env.ELECTRON_RENDERER_URL || isMockBackend || e2eMode.enabled || !!process.env.ARCLIO_SMOKE_URL || readRuntimeSmokeEnabled()
		const cpuModel = os.cpus()[0]?.model ?? 'unknown'
		const osLocale = app.getLocale()
		if (!e2eMode.disableAnalytics) {
			setupAnalytics(process.env.OPENPANEL_CLIENT_ID, process.env.OPENPANEL_CLIENT_SECRET, isDev, installId, {appVersion: app.getVersion(), platform: process.platform, architecture: process.arch, systemVersion: os.release(), modelName: cpuModel, osLocale, appLocale: initialSettings.common.language ?? osLocale})
		}
		const languageRef: {current: ReturnType<typeof pickLanguage>} = {current: pickLanguage(initialSettings.common.language ?? app.getLocale())}
		const recentJobsStore = new RecentJobsStore(userDataPath)
		const queueStore = new QueueStore(userDataPath)
		const playlistManifestStore = new PlaylistManifestStore(userDataPath)
		const probeInfoJsonCache = new ProbeInfoJsonCache(userDataPath)
		await probeInfoJsonCache.sweepExpired()
		const binaryManager = new BinaryManager(userDataPath, {overridesProvider: () => settingsStore.getSync().common.binaryOverrides})

		// Packaged runtime smoke mode — exercises Electron-as-Node and managed
		// yt-dlp before any renderer window or queue lifecycle can interfere.
		if (readRuntimeSmokeEnabled()) {
			const code = await runRuntimeSmokeMode({binaryManager})
			exitWithCode(code)
			return
		}

		const tokenProvider = isMockBackend || e2eMode.useMockTokenProvider ? new MockTokenProvider() : new HiddenWindowTokenProvider()
		const tokenService = new TokenService(tokenProvider)
		const ytDlp = new YtDlp(binaryManager, tokenService, settingsStore, {e2eMode})
		const downloadService = new DownloadService(ytDlp, recentJobsStore, isMockBackend)
		const probeService = new ProbeService(ytDlp, isMockBackend, probeInfoJsonCache)
		const queueService = new QueueService(queueStore, downloadService, undefined, undefined, {manifestStore: playlistManifestStore, writeM3u: writePlaylistM3u}, probeInfoJsonCache)
		await queueService.init()

		// Library: SQLite database + importer service
		const libraryDb = getLibraryDb()
		const metadataService = new MetadataService(libraryDb, binaryManager)
		const libraryImporter = new LibraryImporter(libraryDb, queueService, metadataService)

		// Headless smoke mode — exercises PoT scrape + retry ladder against real
		// YouTube using production services, then exits. No window created.
		const smokeUrl = readSmokeUrl()
		if (smokeUrl) {
			const code = await runSmokeMode({url: smokeUrl, binaryManager, tokenService, probeService, ytDlp})
			tokenService.dispose()
			exitWithCode(code)
			return
		}

		const launch = await settingsStore.recordLaunch()
		if (!e2eMode.disableAnalytics) {
			// Enable analytics now that we know it's a real (non-smoke) session.
			setAnalyticsEnabled(initialSettings.common.analyticsEnabled ?? true)
			const arch: string = process.arch === 'arm64' ? 'arm64' : 'x64'
			trackMain('app_started', {install_channel: detectInstallChannel(app.getName()), platform_arch: `${process.platform}-${arch}`, is_first_run: launch.isFirstRun})
		} else {
			void launch
		}

		const mainWindow = createMainWindow(resolveMainWindowBackgroundColor(initialSettings.common.uiTheme, nativeTheme.shouldUseDarkColors))
		libraryImporter.setMainWindow(mainWindow)

		contextMenu({window: mainWindow.webContents, showSaveImageAs: true, showCopyImageAddress: true, showInspectElement: !app.isPackaged})

		app.on('second-instance', () => {
			if (mainWindow.isDestroyed()) return
			if (mainWindow.isMinimized()) mainWindow.restore()
			mainWindow.focus()
		})

		// Declare tray before the close handler so the handler can reference it.
		let tray: TrayManager | null = null

		async function warnActiveDownloadsThenQuit(): Promise<void> {
			if (downloadService.runningJobCount === 0) {
				app.quit()
				return
			}
			const count = downloadService.runningJobCount
			const lang = languageRef.current
			const {response} = await dialog.showMessageBox(mainWindow, {
				type: 'warning',
				buttons: [mainT(lang, 'dialogs.quitWithActiveDownloads.pause'), mainT(lang, 'dialogs.quitWithActiveDownloads.confirm'), mainT(lang, 'dialogs.quitWithActiveDownloads.keep')],
				defaultId: 2,
				cancelId: 2,
				message: mainT(lang, `dialogs.quitWithActiveDownloads.${pluralKey('message', count)}`, {count}),
				detail: mainT(lang, 'dialogs.quitWithActiveDownloads.detail')
			})
			if (response === 0) {
				await queueService.pauseAll()
				app.quit()
			} else if (response === 1) {
				app.quit()
			}
			// response === 2: keep downloading — do nothing
		}

		mainWindow.on('close', event => {
			const hasTray = tray !== null

			if (process.platform === 'darwin' || !hasTray) {
				// No tray: allow if idle, else intercept and warn
				if (downloadService.runningJobCount === 0) return
				event.preventDefault()
				void warnActiveDownloadsThenQuit()
				return
			}

			// Tray present: always intercept; read persisted behavior async
			event.preventDefault()
			void settingsStore.get().then(async settings => {
				const action = decideCloseAction({platform: process.platform, hasTray, closeBehavior: settings.common.closeBehavior ?? 'ask', runningCount: downloadService.runningJobCount})

				if (action === 'hide') {
					mainWindow.hide()
					return
				}
				if (action === 'quit-direct') {
					app.quit()
					return
				}
				if (action === 'warn-and-quit') {
					await warnActiveDownloadsThenQuit()
					return
				}

				// 'ask-tray': active downloads present — offer the first-time tray dialog
				const lang = languageRef.current
				const {response, checkboxChecked} = await dialog.showMessageBox(mainWindow, {
					type: 'question',
					buttons: [mainT(lang, 'dialogs.closeToTray.hide'), mainT(lang, 'dialogs.closeToTray.quit')],
					defaultId: 0,
					cancelId: 1,
					message: mainT(lang, 'dialogs.closeToTray.message'),
					detail: mainT(lang, 'dialogs.closeToTray.detail'),
					checkboxLabel: mainT(lang, 'dialogs.closeToTray.remember'),
					checkboxChecked: false
				})
				const choice = response === 0 ? 'tray' : 'quit'
				if (checkboxChecked) {
					await settingsStore.update({common: {closeBehavior: choice}})
				}
				trackMain('tray_close_chosen', {choice, remember: checkboxChecked})
				if (choice === 'tray') {
					mainWindow.hide()
				} else {
					await warnActiveDownloadsThenQuit()
				}
			})
		})

		const clipboardWatcher = new ClipboardWatcher(watcherWindowFromBrowserWindow(mainWindow))
		clipboardWatcher.setEnabled(initialSettings.common.clipboardWatchEnabled)

		registerIpcHandlers({mainWindow, binaryManager, downloadService, probeService, settingsStore, queueService, tokenService, languageRef, clipboardWatcher, playlistManifestStore, graphicsPolicyProvider, libraryDb, e2eFixtureAccount: e2eMode.fixtureAccount})

		if (!e2eMode.disableUpdater) {
			registerUpdaterHandlers(mainWindow)
		}

		app.on('render-process-gone', (_event, webContents, details) => {
			log.error(`Renderer process gone: reason=${details.reason} exitCode=${details.exitCode}`)
			if (details.reason === 'clean-exit') return
			const isMainWindow = webContents === mainWindow.webContents
			trackCrashDetectedOncePerSession({kind: 'renderer', windowRole: isMainWindow ? 'main-window' : 'auxiliary-window', reason: details.reason})
			if (!isMainWindow) return
			const lang = languageRef.current
			const opts = {type: 'error' as const, buttons: [mainT(lang, 'dialogs.rendererCrashed.reload'), mainT(lang, 'dialogs.rendererCrashed.quit')], defaultId: 0, cancelId: 1, message: mainT(lang, 'dialogs.rendererCrashed.message'), detail: mainT(lang, 'dialogs.rendererCrashed.detail', {reason: details.reason})}
			void (mainWindow.isDestroyed() ? dialog.showMessageBox(opts) : dialog.showMessageBox(mainWindow, opts)).then(({response}) => {
				const action = decideRendererCrashAction({reason: details.reason, isMainWindow: true, dialogResponse: response})
				if (action === 'reload' && !mainWindow.isDestroyed()) mainWindow.reload()
				else app.quit()
			})
		})

		app.on('child-process-gone', (_event, details) => {
			if (details.reason === 'clean-exit') return
			log.warn(`Child process gone: type=${details.type} reason=${details.reason} exitCode=${details.exitCode} name=${details.name ?? 'unknown'} serviceName=${details.serviceName ?? 'unknown'}`)
			trackCrashDetectedOncePerSession({kind: 'child', type: details.type, reason: details.reason, name: details.name, serviceName: details.serviceName})
		})

		if (process.platform !== 'darwin') {
			try {
				tray = new TrayManager(mainWindow, queueService, languageRef, () => {
					void warnActiveDownloadsThenQuit()
				})
				tray.start()
			} catch (e) {
				log.warn(`Tray init failed — running without tray: ${String(e)}`)
				tray = null
			}
		}

		app.on('before-quit', event => {
			tray?.destroy()
			tray = null
			clipboardWatcher.dispose()
			// activeCount (not runningJobCount) is the correct shutdown gate.
			// runningJobCount excludes jobs mid-pause/mid-cancel (pauseRequested
			// or cancelRequested already true) even though their OS process may
			// not have died yet — quitting straight through that window used to
			// leave a SIGTERM'd yt-dlp/ffmpeg process orphaned (detached: true
			// means Electron exiting does not reap it).
			if (downloadService.activeCount === 0) {
				// Nothing to wait for or cancel — let Electron's own quit proceed
				// (no preventDefault, no app.exit()).
				tokenService.dispose()
				closeLibraryDb()
				log.info('App shutting down')
				return
			}
			event.preventDefault()
			const logInfo = (message: string, meta?: Record<string, unknown>): void => {
				if (meta) log.info(message, meta)
				else log.info(message)
			}
			// app.exit() skips the normal event loop drain, so the WAL connection
			// must be closed explicitly here — otherwise better-sqlite3 never gets
			// a chance to checkpoint, leaving -wal/-shm files to grow unbounded
			// across a session of quits that all take this path (queue actively
			// downloading at quit time).
			const exitAfterClosingDb = (code: number): void => {
				closeLibraryDb()
				app.exit(code) // must use exit(), not quit() — quit() re-emits before-quit causing infinite loop
			}
			if (downloadService.runningJobCount > 0) {
				void cancelQueueBeforeExit({queueService, tokenService, logInfo, exit: exitAfterClosingDb})
				return
			}
			// Every remaining active-job entry is already pausing/cancelling on
			// its own (e.g. "Pause all, then quit"). Wait for the process to
			// actually exit instead of force-cancelling here — cancelling would
			// silently turn "pause and quit" into "cancel and quit" and wipe
			// resumability whenever the earlier SIGTERM hasn't been honored yet.
			// DownloadService's own pause-kill escalation bounds this wait even
			// if a process never responds to signals.
			void downloadService.waitUntilIdle().then(() => finishShutdown({tokenService, logInfo, exit: exitAfterClosingDb}))
		})
	})
}

app.on('window-all-closed', () => {
	// In smoke modes, hidden windows can churn before the runner calls app.exit().
	if (readSmokeUrl() || readRuntimeSmokeEnabled()) return
	app.quit()
})
