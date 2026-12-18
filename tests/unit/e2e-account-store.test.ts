import {describe, expect, it, vi} from 'vitest'

vi.mock('electron', async () => await vi.importActual<Record<string, unknown>>('../__mocks__/electron.js'))

const {E2eAccountStore, offlineFetch} = await import('@main/stores/E2eAccountStore.js')
const {AccountService} = await import('@main/services/AccountService.js')

// Fixture Product E2E drives real download workflows, and downloading requires a
// connected account. The harness must look already paired — without OS keychain
// access and without ever reaching the real account server.
describe('E2eAccountStore', () => {
	it('reports a paired fixture account from memory', () => {
		const store = new E2eAccountStore()

		expect(store.load()).toMatchObject({deviceId: expect.any(String), deviceToken: expect.any(String), accountEmail: expect.stringContaining('@')})
	})

	it('lets the app disconnect it like a real account', () => {
		const store = new E2eAccountStore()
		store.setSyncCursor('42')

		store.clear()

		expect(store.load()).toBeNull()
		expect(store.getSyncCursor()).toBeNull()
	})

	it('keeps the sync cursor in memory', () => {
		const store = new E2eAccountStore()
		store.setSyncCursor('7')

		expect(store.getSyncCursor()).toBe('7')
	})

	it('makes the account service report connected without touching the network', async () => {
		const fetchSpy = vi.fn(offlineFetch)
		const service = new AccountService({baseUrl: 'https://example.test', store: new E2eAccountStore(), fetch: fetchSpy})

		expect(service.status().connected).toBe(true)
		// A plan refresh hits the offline fetch, fails quietly, and leaves the device connected.
		await service.refreshPlan()
		expect(fetchSpy).toHaveBeenCalled()
		expect(service.status().connected).toBe(true)
	})
})

describe('offlineFetch', () => {
	it('refuses every request instead of reaching the real server', async () => {
		await expect(offlineFetch('https://arclio.net/api/account/plan')).rejects.toThrow(/offline/i)
	})
})
