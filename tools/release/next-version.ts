/**
 * Calendar versions, YYYY.M.MICRO in UTC. The month has no leading zero, because npm needs valid SemVer.
 * MICRO counts from 0 within the month.
 */
export function nextVersion(current: string, now: Date): string {
	const year = now.getUTCFullYear(), month = now.getUTCMonth() + 1;
	const [y, m, micro] = current.split('.').map(Number);
	if (y > year || (y === year && m > month)) throw new Error(`Version ${current} is later than today's date.`);
	return `${year}.${month}.${y === year && m === month ? micro + 1 : 0}`;
}
