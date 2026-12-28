// AgentMailbox as the add-on meets it, on this machine: one mailbox that gets email, answering as its server code did on
// 26 December 2026. Nothing leaves the machine and nobody is emailed.

import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Site } from "../api.ts";
import type { Keys } from "../contract.ts";

export const OWN = "ada@acme.agentmailbox.to";

/** What it calls the mailbox `address`. */
export const uuidOf = (address: string) => `uuid of ${address}`;

type Fields = Record<string, unknown>;

/**
 * Keys, what they may do, and the addresses they open. They are a whole account's: they name the mailbox whose emails
 * they list.
 */
type Account = { keys: Keys; readonly may: readonly string[]; readonly opens: string[] };

/** AgentMailbox has two sets of names for what keys may do: one for a mailbox's own, and one for a named agent's. */
const MAILBOX_MAY = ["mailbox/send", "mailbox/receive"];
const agentMay = (name: string) => `https://api.agentmailbox.to/${name}`;

/** Keys with one of these mark an email as read when they open it. */
const MARK_READ = ["mailbox/receive", agentMay("messages:update")];

export type Arriving = {
	readonly from?: string;
	readonly subject?: string;
	readonly text?: string | null;
	readonly html?: string | null;
	readonly thread?: string;
	readonly at?: number;
	readonly dmarc?: string | null;
	readonly held?: boolean;
	readonly files?: readonly { readonly filename: string; readonly content_type: string; readonly size: number }[];
};

type Kept = Required<Arriving> & { readonly id: string; read: boolean; held: boolean };

/** A send is known by its key this long. The same key sends again after it. */
const KEY_KNOWN_MS = 24 * 60 * 60_000;

/** An email AgentMailbox took in to send, as it would go out. */
export type Gone = {
	readonly key: string;
	readonly from: string;
	readonly to: readonly string[];
	readonly cc: readonly string[];
	readonly subject: string;
	readonly text: string;
	readonly answers: string | undefined;
	readonly quoted: boolean;
};

/**
 * What happens to a send, once: `lost`: the line drops before it arrives. `cut`: it is taken, and the line drops before
 * the answer. A promise: it is taken once that settles. Otherwise the answer is this one and nothing is sent.
 */
type Fault = "lost" | "cut" | Promise<void> | { readonly status: number; readonly body: Fields };

export type StandIn = {
	readonly site: Site;
	readonly keys: Keys;
	readonly gone: Gone[];
	/** Every request it got, as `GET /mailboxes`. */
	readonly asked: string[];
	/** Faults for the next sends, in order. */
	readonly faults: Fault[];
	/** Fields added to the answers of the next sends, in order. */
	readonly notes: Fields[];
	/** The keys of the emails it lost sight of: it can't say whether they went. */
	readonly lostSight: Set<string>;
	/** The addresses the keys open. */
	readonly opens: string[];
	/** While true it answers nothing but errors. */
	down: boolean;
	/** While true something on the way answers instead, with a page of its own. */
	blocked: boolean;
	/** How long it says a token lasts, in seconds. */
	tokensLast: number | undefined;
	/** The received emails are listed once this settles. */
	listing: Promise<void>;
	arrives(mail?: Arriving): string;
	/** A held email's text becomes readable. */
	release(id: string): void;
	remove(id: string): void;
	/** Tokens it gave out stop working. */
	forgetTokens(): void;
	changeKeys(): Keys;
	/** The keys of one more mailbox, which gets no email. */
	another(): Keys;
	/** The keys of an agent somebody named at AgentMailbox, for the same mailbox as `keys`, which may do all of `may`. */
	agentKeys(...may: string[]): Keys;
	close(): Promise<void>;
};

export async function standIn(): Promise<StandIn> {
	const inbox: Kept[] = [];
	const gone: Gone[] = [];
	const asked: string[] = [];
	const faults: Fault[] = [];
	const notes: Fields[] = [];
	const lostSight = new Set<string>();
	const accounts: Account[] = [];
	const tokens = new Map<string, Account>();
	/** When each send was taken, by its key. */
	const takenAt = new Map<string, number>();
	let clock = 0;

	function accountFor(address: string, may = MAILBOX_MAY): Account {
		const clientId = `client-${accounts.length + 1}`;
		const account = { keys: { clientId, clientSecret: `secret-${randomUUID()}` }, may, opens: [address] };
		accounts.push(account);
		return account;
	}
	const own = accountFor(OWN);

	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://stand-in");
		const path = url.pathname.replace("/api/v1/system", "");
		asked.push(`${request.method} ${path}`);
		if (it.down) return answer(response, 503, { message: "Service Unavailable" });
		if (it.blocked) return void response.writeHead(200, { "content-type": "text/html" }).end("<h1>Sign in</h1>");
		const body = await bodyOf(request);
		if (path === "/oauth2/token") {
			const found = accounts.find(({ keys: { clientId, clientSecret } }) => {
				const wanted = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
				return request.headers.authorization === `Basic ${wanted}`;
			});
			if (found === undefined) return answer(response, 400, { error: "invalid_client" });
			const named = new URLSearchParams(body).get("scope")?.split(" ") ?? [];
			if (!named.every((each) => found.may.includes(each))) return answer(response, 400, { error: "invalid_grant" });
			const token = randomUUID();
			tokens.set(token, found);
			return answer(response, 200, { access_token: token, expires_in: it.tokensLast, token_type: "Bearer" });
		}
		const account = tokens.get((request.headers.authorization ?? "").replace("Bearer ", ""));
		if (account === undefined) return answer(response, 401, { message: "Unauthorized" });
		if (path === "/mailboxes") {
			const mailboxes = account.opens.map((each) => ({ id: uuidOf(each), email_address: each, status: "active" }));
			return answer(response, 200, { mailboxes, total: mailboxes.length, limit: 50, offset: 0 });
		}
		if (path === "/mailboxes/messages") {
			await it.listing;
			return listed(response, account, url.searchParams);
		}
		if (path.startsWith("/mailboxes/messages/")) return opened(response, account, decodeURIComponent(path.slice(20)));
		if (path === "/send/status")
			return answer(response, 200, statusOf(url.searchParams.get("idempotency_key") ?? ""));
		if (path === "/send" && request.method === "POST")
			return taken(request, response, account, JSON.parse(body) as Fields);
		answer(response, 404, { error: "Not found" });
	});

	function listed(response: ServerResponse, account: Account, asking: URLSearchParams) {
		const mailbox = account.opens.find((each) => uuidOf(each) === asking.get("mailbox_id"));
		if (mailbox === undefined)
			return answer(response, 400, {
				error: "Missing required parameter",
				hint: "Provide the mailbox_id query parameter with a valid mailbox UUID.",
				code: "MISSING_MAILBOX_ID",
			});
		const limit = Number(asking.get("limit"));
		const offset = Number(asking.get("offset"));
		const unreadOnly = asking.get("is_read") === "false";
		const all = inbox
			.filter((mail) => mailbox === OWN && (!unreadOnly || !mail.read))
			.toSorted((one, other) => other.at - one.at);
		answer(response, 200, {
			messages: all.slice(offset, offset + limit).map(rowOf),
			total: all.length,
			limit,
			offset,
		});
	}

	function opened(response: ServerResponse, account: Account, id: string) {
		const mail = inbox.find((each) => each.id === id);
		if (mail === undefined)
			return answer(response, 404, { error: "Message not found", hint: "Verify the message_id is correct." });
		if (mail.held)
			return answer(response, 402, {
				error: "Message held for daily limit",
				message:
					"This email was received when your daily limit was reached. Content is unavailable until processed.",
				code: "MESSAGE_HELD_FOR_LIMIT",
			});
		if (account.may.some((each) => MARK_READ.includes(each))) mail.read = true;
		const { has_attachments: _has, attachment_count: _count, ...row } = rowOf(mail);
		answer(response, 200, {
			...row,
			body_text: mail.text,
			body_html: mail.html,
			attachments: mail.files.map((file) => ({ id: randomUUID(), ...file, is_quarantined: false })),
			has_attachments: mail.files.length > 0,
		});
	}

	async function taken(request: IncomingMessage, response: ServerResponse, account: Account, body: Fields) {
		const fault = faults.shift();
		if (fault === "lost") return void request.socket.destroy();
		if (fault instanceof Promise) await fault;
		else if (typeof fault === "object") return answer(response, fault.status, fault.body);
		const from = String(body.from);
		if (!account.opens.includes(from)) return answer(response, 403, { error: "Unauthorized from address" });
		const key = String(body.idempotency_key);
		const isKnown = Date.now() - (takenAt.get(key) ?? 0) < KEY_KNOWN_MS;
		if (!isKnown) {
			takenAt.set(key, Date.now());
			const answers = body.in_reply_to as string | undefined;
			const subject = String(body.subject);
			gone.push({
				key,
				from,
				to: body.to as string[],
				cc: (body.cc ?? []) as string[],
				subject: answers !== undefined && !/^re:/i.test(subject) ? `Re: ${subject}` : subject,
				text: String(body.body_text),
				answers,
				quoted: answers !== undefined && body.quote_reply !== false,
			});
		}
		if (fault === "cut") return void request.socket.destroy();
		answer(response, 202, {
			message_id: randomUUID(),
			status: isKnown ? "sent" : "queued",
			idempotent: isKnown,
			...(isKnown ? { note: "Email was already sent with this idempotency_key" } : {}),
			...(isKnown && lostSight.has(key) ? { status: "failed", error_code: "UNCONFIRMED_SES_DISPATCH" } : {}),
			...notes.shift(),
		});
	}

	function statusOf(key: string): Fields {
		const found = takenAt.has(key);
		if (!found) return { found, action: "send" };
		return lostSight.has(key) ? { found, status: "failed", action: "retry" } : { found, status: "sent" };
	}

	await once(server.listen(0, "127.0.0.1"), "listening");
	const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const it: StandIn = {
		site: { api: at, token: `${at}/oauth2/token` },
		get keys() {
			return own.keys;
		},
		gone,
		asked,
		faults,
		notes,
		lostSight,
		opens: own.opens,
		down: false,
		blocked: false,
		tokensLast: 3600,
		listing: Promise.resolve(),
		arrives: (mail = {}) => {
			clock += 1;
			const id = randomUUID();
			inbox.push({
				id,
				read: false,
				from: "bo@example.com",
				subject: "Hello",
				text: "Hello Ada",
				html: null,
				thread: randomUUID(),
				at: Date.now() + clock,
				dmarc: "PASS",
				held: false,
				files: [],
				...mail,
			});
			return id;
		},
		release: (id) => {
			for (const mail of inbox) if (mail.id === id) mail.held = false;
		},
		remove: (id) => {
			inbox.splice(
				inbox.findIndex((mail) => mail.id === id),
				1,
			);
		},
		forgetTokens: () => tokens.clear(),
		changeKeys: () => {
			own.keys = { ...own.keys, clientSecret: `secret-${randomUUID()}` };
			tokens.clear();
			return own.keys;
		},
		another: () => accountFor(`desk-${accounts.length}@acme.agentmailbox.to`).keys,
		agentKeys: (...may) => accountFor(OWN, may.map(agentMay)).keys,
		close: async () => {
			server.closeAllConnections();
			await new Promise((closed) => server.close(closed));
		},
	};
	return it;
}

function rowOf(mail: Kept): Fields {
	return {
		id: mail.id,
		message_id: mail.id,
		thread_id: mail.thread,
		from: mail.from,
		to: [OWN],
		cc: [],
		subject: mail.subject,
		received_at: new Date(mail.at).toISOString().replace("Z", "+00:00"),
		is_read: mail.read,
		is_archived: false,
		labels: [],
		has_attachments: mail.files.length > 0,
		attachment_count: mail.files.length,
		auth_verdicts: mail.dmarc === null ? {} : { dmarc: mail.dmarc },
		dmarc: mail.dmarc,
		is_spam: false,
		...(mail.held ? { held_for_limit: true, held_info: { message: "Daily receive limit reached." } } : {}),
	};
}

async function bodyOf(request: IncomingMessage): Promise<string> {
	let text = "";
	for await (const chunk of request.setEncoding("utf8")) text += chunk;
	return text;
}

function answer(response: ServerResponse, status: number, body: Fields): void {
	response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}
