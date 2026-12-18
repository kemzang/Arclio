import {AccountStore, type StoredAccount} from './AccountStore.js'

const FIXTURE_ACCOUNT: StoredAccount = {deviceToken: 'e2e-fixture-device-token', deviceId: 'e2e-fixture-device', accountEmail: 'e2e@arclio.test', pairedAt: 0}

/**
 * An already-paired account for Fixture Product E2E. Downloading requires a
 * connected account, and the harness can neither write a token through the OS
 * keychain nor pair against the real server — so this store holds a fixture
 * account in memory and never touches disk or `safeStorage`.
 *
 * Only ever constructed when the E2E harness is active (see e2eHarness.ts).
 */
export class E2eAccountStore extends AccountStore {
	private account: StoredAccount | null = {...FIXTURE_ACCOUNT}
	private cursor: string | null = null

	override save(account: StoredAccount): boolean {
		this.account = {...account}
		return true
	}

	override load(): StoredAccount | null {
		return this.account ? {...this.account} : null
	}

	override getSyncCursor(): string | null {
		return this.cursor
	}

	override setSyncCursor(cursor: string): void {
		this.cursor = cursor
	}

	override clear(): void {
		this.account = null
		this.cursor = null
	}
}

/**
 * Fetch for the E2E account: the fixture token means nothing to the real server,
 * and deterministic E2E must never reach it. Plan refreshes fail quietly
 * (AccountService keeps the previous value), so the device stays connected.
 */
export function offlineFetch(input: Parameters<typeof globalThis.fetch>[0]): Promise<Response> {
	const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
	return Promise.reject(new Error(`E2E account is offline; refused request to ${url}`))
}
