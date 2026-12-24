import { describe, expect, it } from 'vitest';
import { nextVersion } from './next-version.ts';
import { isNewer } from '../../src/lib/server/updates.ts';

const december = new Date('2026-12-24T12:00:00Z');

describe('next version', () => {
	it('counts from 0 in each month, without a leading zero', () => {
		expect(nextVersion('2026.12.0', december)).toBe('2026.12.1');
		expect(nextVersion('2026.12.9', december)).toBe('2026.12.10');
		expect(nextVersion('2026.12.3', new Date('2027-01-02T12:00:00Z'))).toBe('2027.1.0');
	});
	it('follows the old 0.x versions, and copies on them see the update', () => {
		expect(nextVersion('0.3.1', december)).toBe('2026.12.0');
		expect(isNewer('2026.12.0', '0.3.1')).toBe(true);
		expect(isNewer('2027.1.0', '2026.12.9')).toBe(true);
	});
	it('refuses to go back in time', () => {
		expect(() => nextVersion('2027.1.0', december)).toThrow('later than');
	});
});
