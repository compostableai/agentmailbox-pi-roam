// What a look at the mailbox changes: which emails are new, and which of those start an agent. No I/O.

import { type EpochMs, epochOf } from "@earendil-works/pi-roam/v1";
import { PAGE, type Received } from "./api.ts";
import type { Headline, Starts } from "./contract.ts";

/** AgentMailbox may list an email this long after newer ones: it looks for lost ones twice a day. */
const LATE_MS = 2 * 24 * 60 * 60_000;

/** How often a look goes back as far as such an email can stand. The others stop at a page with one they know. */
const THOROUGH_EVERY_MS = 60 * 60_000;

/** The most pages one look reads to catch up. Emails further back start no agent. */
export const PAGES_MAX = 40;

/** The most emails that are remembered as seen: as far back as a look goes, one that was held back is still found. */
const SEEN_MAX = PAGES_MAX * PAGE;

export type Waiting = {
	readonly email: string;
	readonly thread: string;
	readonly name: string;
	readonly from: string;
	/** When it was found, which can be long after it came in. */
	readonly at: EpochMs;
};

export type Seen = {
	readonly inbox: Headline[];
	/** Every email that could be read and came in after `since`. One that is held back is new once it can be read. */
	readonly seen: { readonly id: string; readonly at: EpochMs }[];
	/** Emails from before this are never new. By AgentMailbox's clock. */
	readonly since: EpochMs;
	/** When a look last went all the way back to `since`. */
	readonly thoroughAt: EpochMs;
	/** Emails an agent is still to be told about, the oldest first. */
	readonly waiting: Waiting[];
};

/** What is there when the mailbox is connected: none of it is new. */
export function firstLook(listed: readonly Received[]): Seen {
	const since = listed.reduce((last, { headline }) => (headline.at > last ? headline.at : last), 0 as EpochMs);
	return { inbox: listed.map(({ headline }) => headline), seen: [], since, thoroughAt: 0 as EpochMs, waiting: [] };
}

function isKnown({ seen, since }: Seen, { id, at }: Headline): boolean {
	return at <= since || seen.some((each) => each.id === id);
}

function isThorough({ thoroughAt }: Seen, now: EpochMs): boolean {
	return now - thoroughAt >= THOROUGH_EVERY_MS;
}

/** Whether the look at `now` ends with this page of the list, which has the newest first. */
export function isCaughtUp(before: Seen, page: readonly Received[], now: EpochMs): boolean {
	const last = page.at(-1)?.headline.at ?? 0;
	return last <= before.since || (!isThorough(before, now) && page.some(({ headline }) => isKnown(before, headline)));
}

export function nextLook(before: Seen, listed: readonly Received[], starts: Starts | null, now: EpochMs): Seen {
	const unknown = listed.filter(({ headline }) => !isKnown(before, headline));
	const fresh = unknown.filter(({ headline }) => !headline.held);
	const held = unknown.filter(({ headline }) => headline.held).map(({ headline }) => headline.at - 1);
	const all = [...fresh.map(({ headline: { id, at } }) => ({ id, at })), ...before.seen].toSorted(
		(one, other) => other.at - one.at,
	);
	// Any other look may not have seen every email that is held back or late.
	const late = isThorough(before, now) ? Math.min((all[0]?.at ?? 0) - LATE_MS, ...held) : 0;
	const since = epochOf(Math.max(before.since, late, all[SEEN_MAX]?.at ?? 0));
	const waiting = fresh
		.filter(({ headline }) => starts !== null && startsAgent(starts, headline))
		.map(({ headline, thread }) => ({
			email: headline.id,
			thread,
			name: nameOf(headline),
			from: headline.from,
			at: now,
		}))
		.toReversed();
	return {
		inbox: listed.slice(0, PAGE).map(({ headline }) => headline),
		seen: all.filter(({ at }) => at > since),
		since,
		thoroughAt: isThorough(before, now) ? now : before.thoroughAt,
		waiting: [...before.waiting, ...waiting],
	};
}

/** What waits after a try for `tried`. If that isn't done with, it goes behind the others: it must not hold them up. */
export function afterTrying(waiting: readonly Waiting[], tried: Waiting, isDone: boolean): Waiting[] {
	const others = waiting.filter(({ email }) => email !== tried.email);
	return isDone || others.length === waiting.length ? others : [...others, tried];
}

/** Only an address on the list, and only when its domain vouches for the email: anyone can write a name on an email. */
export function startsAgent({ from }: Starts, email: Pick<Headline, "from" | "proven">): boolean {
	if (!email.proven || email.from === "") return false;
	const domain = email.from.slice(email.from.lastIndexOf("@"));
	return from.some((each) => {
		const listed = each.trim().toLowerCase();
		return listed === email.from || listed === domain;
	});
}

function nameOf({ subject, from }: Headline): string {
	return (subject.trim() || `Email from ${from}`).slice(0, 80);
}
