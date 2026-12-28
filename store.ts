// The server's own tables: which mailbox has which address, the emails agents wrote, and which conversation answers which
// email thread.

import {
	arr,
	bool,
	EpochMs,
	epochNow,
	epochPlus,
	eq,
	type FacetHost,
	invalid,
	json,
	lt,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	query,
	SessionId,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Address, DraftId, Mail, MailboxId, Outcome } from "./contract.ts";
import { mailPlugin } from "./plugin.ts";

/** Longer than any question about a draft stays open. */
const DRAFT_KEPT_MS = 30 * 24 * 60 * 60_000;

const TimeOrNull = union([EpochMs, nul()]);
const OutcomeOrNull = union([Outcome, nul()]);

/** By address: two mailboxes with the same one would both start an agent for each email. */
const Connected = mailPlugin.table("connected", {
	version: 1,
	columns: { address: str(), mailbox: MailboxId },
	key: ["address"],
	indexes: { by_mailbox: ["mailbox"] },
});

const Drafts = mailPlugin.table("drafts", {
	version: 1,
	columns: {
		draft: str(),
		mailbox: MailboxId,
		session: SessionId,
		mail: json(Mail, { version: 1 }),
		at: EpochMs,
		handed: json(TimeOrNull, { version: 1 }),
		outcome: json(OutcomeOrNull, { version: 1 }),
	},
	key: ["draft"],
	indexes: { by_mailbox: ["mailbox"], by_time: ["at"] },
});

const Threads = mailPlugin.table("threads", {
	version: 1,
	columns: { mailbox: MailboxId, thread: str(), session: WorkspaceId },
	key: ["mailbox", "thread"],
});

/** An email an agent wrote. */
export const KeptDraft = obj({
	mailbox: MailboxId,
	/** Whose agent wrote it: no other session sends it. */
	session: SessionId,
	mail: Mail,
	/** When it was first handed to AgentMailbox; `null`: it never was. */
	handed: TimeOrNull,
	outcome: OutcomeOrNull,
});
export type KeptDraft = Static<typeof KeptDraft>;

export const Store = mailPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		connected: method(obj({}), arr(MailboxId)),
		/** Gives `mailbox` this address and no other, or none. `false`: another mailbox has it. */
		setConnected: method(obj({ mailbox: MailboxId, address: union([Address, nul()]) }), bool()),
		draft: method(obj({ draft: DraftId }), union([KeptDraft, nul()])),
		/** Keeps a new draft; one that is there stays as it was. */
		keepDraft: method(obj({ draft: DraftId, mailbox: MailboxId, session: SessionId, mail: Mail })),
		/** Marks a draft as handed to AgentMailbox. Answers since when it is, and whether it was `before` this call. */
		handOver: method(obj({ draft: DraftId }), obj({ since: EpochMs, before: bool() })),
		/** Keeps what became of a draft, and answers it. What went stays `sent`, whatever another call of it says. */
		settle: method(obj({ draft: DraftId, outcome: Outcome }), Outcome),
		conversation: method(obj({ mailbox: MailboxId, thread: str() }), union([WorkspaceId, nul()])),
		setConversation: method(obj({ mailbox: MailboxId, thread: str(), session: WorkspaceId })),
		/** Forgets the emails that were written too long ago. */
		sweep: method(),
		forget: method(obj({ mailbox: MailboxId })),
	},
});

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Store, (_params, self) => {
		const connected = self.table(Connected);
		const drafts = self.table(Drafts);
		const threads = self.table(Threads);
		return {
			connected: (_args, ctx) =>
				self.tx(async (tx) => {
					const all: MailboxId[] = [];
					for await (const { mailbox } of tx.rows(connected, query(Connected))) all.push(mailbox);
					return all;
				}, ctx),
			setConnected: ({ mailbox, address }, ctx) =>
				self.tx(async (tx) => {
					const before = address === null ? undefined : await tx.get(connected, { address });
					if (before !== undefined) return before.mailbox === mailbox;
					tx.deleteWhere(connected, (row) => eq(row.mailbox, mailbox));
					if (address !== null) tx.put(connected, { address, mailbox });
					return true;
				}, ctx),
			draft: ({ draft }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(drafts, { draft });
					if (row === undefined) return null;
					const { mailbox, session, mail, handed, outcome } = row;
					return { mailbox, session, mail, handed, outcome };
				}, ctx),
			keepDraft: (kept, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(drafts, { draft: kept.draft })) !== undefined) return null;
					tx.put(drafts, { ...kept, at: epochNow(), handed: null, outcome: null });
					return null;
				}, ctx),
			handOver: ({ draft }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(drafts, { draft });
					if (row === undefined) throw invalid("args", "agentmailbox: this email is no longer kept");
					if (row.handed !== null) return { since: row.handed, before: true };
					const since = epochNow();
					tx.update(drafts, { draft }, { handed: since });
					return { since, before: false };
				}, ctx),
			settle: ({ draft, outcome }, ctx) =>
				self.tx(async (tx) => {
					const before = (await tx.get(drafts, { draft }))?.outcome;
					if (before?.outcome === "sent") return before;
					tx.update(drafts, { draft }, { outcome });
					return outcome;
				}, ctx),
			conversation: ({ mailbox, thread }, ctx) =>
				self.tx(async (tx) => (await tx.get(threads, { mailbox, thread }))?.session ?? null, ctx),
			setConversation: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(threads, row);
					return null;
				}, ctx),
			sweep: (ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(drafts, (row) => lt(row.at, epochPlus(epochNow(), -DRAFT_KEPT_MS)));
					return null;
				}, ctx),
			forget: ({ mailbox }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(connected, (row) => eq(row.mailbox, mailbox));
					tx.deleteWhere(drafts, (row) => eq(row.mailbox, mailbox));
					tx.deleteWhere(threads, (row) => eq(row.mailbox, mailbox));
					return null;
				}, ctx),
		};
	});
}
