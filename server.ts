import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import {
	agentTool,
	arr,
	BACKGROUND_CONTEXT,
	bool,
	type Caller,
	type Ctx,
	callerKeyOf,
	contribute,
	defineFacet,
	EpochMs,
	epochNow,
	forbidden,
	invalid,
	isChordError,
	nul,
	obj,
	PersonId,
	type PiRoamPrincipal,
	type RequestId,
	reportError,
	type SessionId,
	type Static,
	sessionOf,
	str,
	ThingPlace,
	union,
	type WorkspaceId,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import {
	makeWorkspace,
	RequestOutcomeOf,
	ServerRuntime,
	serveRequestTypes,
	Things,
	thingServer,
	WorkspaceKindOf,
} from "@earendil-works/pi-roam/v1/server";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { AgentMailbox, LIVE, MailboxError, PAGE, type Received, type Site } from "./api.ts";
import { afterTrying, firstLook, isCaughtUp, nextLook, PAGES_MAX, startsAgent, type Waiting } from "./arrivals.ts";
import {
	Address,
	EmailId,
	Headline,
	isAddress,
	type Keys,
	type Mail,
	type MailboxId,
	MailboxKind,
	type NewMail,
	type Outcome,
	type Reply,
	SendApproval,
	Starts,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { mailPlugin } from "./plugin.ts";
import { type KeptDraft, Store, serveStore } from "./store.ts";
import { visible } from "./visible.ts";

const LOOK_EVERY_MS = 60_000;

/** The most emails one look tells agents about: a flood of them opens no hundred conversations at once. */
const STARTS_MAX = 10;

/** An email nobody could start an agent for is let go after this long. */
const WAITING_MS = 24 * 60 * 60_000;

/** How long a conversation gets to take an email. One whose machine is away never answers. */
const START_MS = 20_000;

/** How long to wait before each new try when AgentMailbox doesn't answer. */
const PAUSES_MS = [1000, 4000, 10_000];

/** AgentMailbox knows a send by its key for a day. Handing one over again later could send it twice. */
const KEY_KNOWN_MS = 20 * 60 * 60_000;

const KeptValue = obj({
	address: union([Address, nul()]),
	/** What AgentMailbox calls the mailbox. */
	uuid: str(),
	/** What Roam's secret store calls the keys. */
	keys: union([str(), nul()]),
	trouble: union([str(), nul()]),
	asks: bool(),
	starts: union([Starts, nul()]),
	/** Who switched `starts` on: the conversations it begins are theirs. */
	startsFor: union([PersonId, nul()]),
	inbox: arr(Headline),
	seen: arr(obj({ id: EmailId, at: EpochMs })),
	since: EpochMs,
	thoroughAt: EpochMs,
	waiting: arr(obj({ email: EmailId, thread: str(), name: str(), from: str(), at: EpochMs })),
});

type KeptValue = Static<typeof KeptValue>;

const UNCONNECTED: KeptValue = {
	address: null,
	uuid: "",
	keys: null,
	trouble: null,
	asks: true,
	starts: null,
	startsFor: null,
	inbox: [],
	seen: [],
	since: 0 as EpochMs,
	thoroughAt: 0 as EpochMs,
	waiting: [],
};

const Kept = mailPlugin.thingValue(MailboxKind, "kept", { version: 1, schema: KeptValue, empty: UNCONNECTED });

type Context = Ctx<PiRoamPrincipal>;

export default defineFacet((host, self) => {
	serveStore(host);
	serveRequestTypes(self, [SendApproval]);

	const site: Site = {
		api: process.env.AGENTMAILBOX_API_URL ?? LIVE.api,
		token: process.env.AGENTMAILBOX_TOKEN_URL ?? LIVE.token,
	};
	/** A client keeps its token, so a look a minute asks for one an hour. `keys`: what the secret store calls its keys. */
	const clients = new Map<MailboxId, { readonly keys: string; readonly client: AgentMailbox }>();
	/** The look running at each mailbox: two at once could start two agents for one email. */
	const looks = new Map<MailboxId, Promise<null>>();
	/**
	 * The lock around whatever changes a mailbox's address and keys. They are stored before they are kept, and what isn't
	 * kept is cleared away, so a second change beside the first would clear away its new keys.
	 */
	const changing = (mailbox: MailboxId) => `agentmailbox: the keys of ${mailbox}`;

	thingServer(host, MailboxKind, {
		values: [Kept],
		deleted: async (thing, ctx) => {
			clients.delete(thing);
			await (await ctx.get(Store, {})).forget({ mailbox: thing }, ctx);
		},
		implement: ({ thing, caller, self }) => {
			const kept = Kept.at(self, thing);
			const runtime = self.registry(ServerRuntime);

			return {
				address: () => self.derive([kept.value], ([{ address }]) => address),
				trouble: () => self.derive([kept.value], ([{ trouble }]) => trouble),
				inbox: () => self.derive([kept.value], ([{ inbox }]) => inbox),
				asks: () => self.derive([kept.value], ([{ asks }]) => asks),
				starts: () => self.derive([kept.value], ([{ starts }]) => starts),

				look: async (ctx) => {
					// A look ends early when whoever asked for it leaves. The others then look for themselves.
					for (let running = looks.get(thing); running !== undefined; running = looks.get(thing)) {
						const isDone = await running.then(
							() => true,
							() => false,
						);
						if (isDone) return null;
					}
					const own = look(ctx).finally(() => looks.delete(thing));
					looks.set(thing, own);
					return own;
				},

				open: async ({ email: id }, ctx) => {
					const email = await told(async () => (await client(ctx)).email(id));
					await kept.update(
						(value) => ({
							...value,
							inbox: value.inbox.map((each) => (each.id === id ? { ...each, unread: email.unread } : each)),
						}),
						ctx,
					);
					return email;
				},

				page: async (asked, ctx) => {
					const { uuid } = kept.value.value;
					const listed = await told(async () => (await client(ctx)).received({ uuid, ...asked }));
					return listed.map(({ headline }) => headline);
				},

				draft: async ({ call, mail }, ctx) => {
					const session = agentOf(caller);
					// With the email itself: a session brought back from a backup counts its calls again.
					const draft = createHash("sha256")
						.update(JSON.stringify([thing, session, call, mail]))
						.digest("hex");
					const store = await ctx.get(Store, {});
					const before = await store.draft({ draft }, ctx);
					const whole = before?.mail ?? (await told(() => wholeMail(mail, ctx)));
					if (before === null) await store.keepDraft({ draft, mailbox: thing, session, mail: whole }, ctx);
					return { draft, mail: whole, asks: kept.value.value.asks };
				},

				send: async ({ draft, request }, ctx) => {
					const session = agentOf(caller);
					const store = await ctx.get(Store, {});
					const row = await store.draft({ draft }, ctx);
					if (row === null || row.mailbox !== thing || row.session !== session)
						throw invalid("args", "agentmailbox: this email is no longer kept");
					if (row.outcome !== null) return row.outcome;
					let outcome = await refusal(draft, row, request, ctx);
					if (outcome === undefined) outcome = await handOver(draft, row, ctx);
					// This call handed it over before and was cut.
					else if (row.handed !== null) {
						const note = `This email may have gone already. After that it was ${outcome.outcome}. ${outcome.note}`;
						outcome = { outcome: "unclear", note: note.trimEnd() };
					}
					return store.settle({ draft, outcome }, ctx);
				},

				connect: (keys, ctx) => navigator.locks.request(changing(thing), () => connect(keys, ctx)),

				disconnect: (ctx) =>
					navigator.locks.request(changing(thing), async () => {
						await kept.update(() => UNCONNECTED, ctx);
						clients.delete(thing);
						await tidy(ctx);
						return null;
					}),

				setAsks: ({ asks }, ctx) => kept.update((value) => ({ ...value, asks }), ctx),

				setStarts: ({ starts }, ctx) => {
					if (caller.kind !== "person") throw forbidden("agentmailbox: only a person lets emails start an agent");
					const startsFor = starts === null ? null : caller.person;
					const isWanted = ({ from }: Waiting) => starts !== null && startsAgent(starts, { from, proven: true });
					return kept.update(
						(value) => ({ ...value, starts, startsFor, waiting: value.waiting.filter(isWanted) }),
						ctx,
					);
				},
			};

			async function connect(keys: Keys, ctx: Context): Promise<null> {
				const tried = new AgentMailbox(keys, site);
				const { uuid, address, listed } = await told(async () => {
					const boxes = await tried.mailboxes();
					const [box] = boxes;
					if (box === undefined) throw new MailboxError("refused", "These keys open no mailbox.");
					if (boxes.length > 1)
						throw new MailboxError(
							"refused",
							`These keys open ${boxes.length} mailboxes. Use the keys of one mailbox.`,
						);
					const listed = await tried.received({ uuid: box.uuid, page: 1, unread: false });
					await register(box.address, ctx);
					return { ...box, listed };
				});
				const value = new TextEncoder().encode(JSON.stringify(keys));
				const secrets = await ctx.get(Secrets, {});
				const token = await secrets.put({ thing, value }, ctx).finally(() => value.fill(0));
				await kept.update(
					(before) => ({
						...before,
						// New keys of the same mailbox: what came in since the last look is still new.
						...(before.address === address ? {} : firstLook(listed)),
						address,
						uuid,
						keys: token,
						trouble: null,
					}),
					ctx,
				);
				clients.set(thing, { keys: token, client: tried });
				await tidy(ctx);
				return null;
			}

			/**
			 * Has the secret store and the registered address follow what is kept. Whoever connected or disconnected the
			 * mailbox may have left halfway.
			 */
			async function tidy(ctx: Context): Promise<void> {
				const { address, keys } = kept.value.value;
				await (await ctx.get(Secrets, {})).keepOnly({ thing, tokens: keys === null ? [] : [keys] }, ctx);
				// Last: nobody looks at a mailbox without an address again, and old keys would stay.
				await register(address, ctx);
			}

			async function register(address: string | null, ctx: Context): Promise<void> {
				if (await (await ctx.get(Store, {})).setConnected({ mailbox: thing, address }, ctx)) return;
				throw new MailboxError(
					"refused",
					`Another mailbox in this Roam is connected to ${address} already. Disconnect that one first.`,
				);
			}

			async function client(ctx: Context): Promise<AgentMailbox> {
				const { keys } = kept.value.value;
				if (keys === null) throw new MailboxError("keys", "This mailbox isn't connected yet.");
				const before = clients.get(thing);
				if (before?.keys === keys) return before.client;
				try {
					const client = await withSecret(
						await ctx.get(Secrets, {}),
						{ thing, token: keys },
						(value) => new AgentMailbox(JSON.parse(new TextDecoder().decode(value)) as Keys, site),
						ctx,
					);
					// Somebody may have disconnected meanwhile, and then nothing keeps the keys.
					if (kept.value.value.keys === keys) clients.set(thing, { keys, client });
					return client;
				} catch (error) {
					if (!valueUnavailable(error)) throw error;
					throw new MailboxError("keys", "Roam can't read the keys any more. Connect the mailbox again.");
				}
			}

			/** Where the mailbox lives now. Asked as the server: an agent may hold it from below, and doesn't see up there. */
			function home(ctx: Context): Promise<WorkspaceId> {
				return runtime.value.host.root((root) => placeOf(thing, root), ctx);
			}

			async function look(ctx: Context): Promise<null> {
				const { keys } = kept.value.value;
				let trouble = await troubleIn(async () => {
					await navigator.locks.request(changing(thing), { ifAvailable: true }, async (lock) => {
						if (lock !== null) await tidy(ctx);
					});
					if (keys === null) return;
					const now = epochNow();
					const listed = await newest(await client(ctx), kept.value.value, now, ctx);
					const looked = (value: KeptValue): KeptValue =>
						value.keys === keys ? { ...value, ...nextLook(value, listed, value.starts, now) } : value;
					if (!isDeepStrictEqual(kept.value.value, looked(kept.value.value))) await kept.update(looked, ctx);
				}, ctx);
				trouble = (await startAgents(ctx)) ?? trouble;
				if (trouble !== kept.value.value.trouble)
					await kept.update((value) => (value.keys === keys ? { ...value, trouble } : value), ctx);
				return null;
			}

			/** Tells an agent about each email that waits for one, and answers what went wrong. */
			async function startAgents(ctx: Context): Promise<string | null> {
				let trouble: string | null = null;
				for (const each of kept.value.value.waiting.slice(0, STARTS_MAX)) {
					const { starts, startsFor, waiting } = kept.value.value;
					const isWaiting = waiting.some(({ email }) => email === each.email);
					if (starts === null || startsFor === null || !isWaiting) continue;
					const wrong = await troubleIn(() => startAgent(each, starts, startsFor, ctx), ctx);
					trouble = wrong ?? trouble;
					const isDone = wrong === null || epochNow() - each.at >= WAITING_MS;
					await kept.update((value) => ({ ...value, waiting: afterTrying(value.waiting, each, isDone) }), ctx);
				}
				return trouble;
			}

			async function startAgent(
				{ email, thread, name }: Waiting,
				{ task }: Starts,
				person: PersonId,
				ctx: Context,
			): Promise<void> {
				const session = await conversationFor(thread, name, person, ctx);
				await runtime.value.host.root(
					async (root) =>
						(await root.get(SessionControl, { session })).send(
							{
								text: startText({ address: kept.value.value.address ?? "", email, task }),
								author: { kind: "plugin", plugin: mailPlugin.name, name: "AgentMailbox" },
								requestId: `${thing}:${email}`,
								whenBusy: "steer",
							},
							root,
						),
					withAbortSignal(AbortSignal.timeout(START_MS), ctx),
				);
			}

			/**
			 * The conversation that answers `thread`: the one from before while its agent may read this mailbox, else a new
			 * one where the mailbox lives.
			 */
			async function conversationFor(
				thread: string,
				name: string,
				person: PersonId,
				ctx: Context,
			): Promise<SessionId> {
				const place = await home(ctx);
				if ((await kindOf(place, ctx)) === SessionWorkspace.name) return sessionOf(place);
				const store = await ctx.get(Store, {});
				const things = await ctx.get(Things, {});
				const before = await store.conversation({ mailbox: thing, thread }, ctx);
				if (before !== null) {
					const session = sessionOf(before);
					const agent = callerKeyOf({ kind: "agent", session });
					const may = await things.answerOf({ workspace: before, thing, callerKey: agent }, ctx);
					if (may?.ticks.includes("read")) return session;
				}
				const by = { kind: "person", person } as const;
				const made = await makeWorkspace(things, SessionWorkspace, { workspace: place, name, input: {}, by }, ctx);
				await store.setConversation({ mailbox: thing, thread, session: made.workspace }, ctx);
				return sessionOf(made.workspace);
			}

			/** The whole email that would go out. A reply goes to who wrote, and nobody else. */
			async function wholeMail(mail: Static<typeof NewMail> | Static<typeof Reply>, ctx: Context): Promise<Mail> {
				const { address: from } = kept.value.value;
				if (from === null) throw new MailboxError("keys", "This mailbox isn't connected yet.");
				const text = visible(mail.text);
				if (text.trim() === "") throw new MailboxError("refused", "An email needs a text.");
				if (!("answers" in mail)) {
					const subject = oneLine(mail.subject);
					if (subject === "") throw new MailboxError("refused", "An email needs a subject.");
					return { from, to: mail.to, cc: mail.cc ?? [], subject, text, answers: null };
				}
				const answered = await (await client(ctx)).email(mail.answers);
				if (!isAddress(answered.from))
					throw new MailboxError("refused", "This email names no address that can be answered.");
				const about = oneLine(answered.subject).slice(0, 300);
				const subject = /^re:/i.test(about) ? about : `Re: ${about}`;
				return { from, to: [answered.from], cc: [], subject, text, answers: mail.answers };
			}

			/** Why this draft may not go out, or nothing when it may. */
			async function refusal(
				draft: string,
				{ mail }: KeptDraft,
				request: string | undefined,
				ctx: Context,
			): Promise<Outcome | undefined> {
				if (request === undefined) {
					if (kept.value.value.asks) throw invalid("args", "agentmailbox: a person says yes to this email first");
					return undefined;
				}
				const { outcome } = await ctx.get(RequestOutcomeOf, { request: request as RequestId });
				const now = outcome.value;
				if (now.kind === "open") throw invalid("args", "agentmailbox: nobody has answered yet");
				if (now.kind === "declined") return { outcome: "declined", note: now.why ?? "" };
				if (now.kind === "expired") return { outcome: "declined", note: "Nobody answered in time." };
				if (now.kind !== "resolved") return { outcome: "declined", note: "The question was taken back." };
				const workspace = await home(ctx);
				const things = await ctx.get(Things, {});
				for (const { person, answer } of now.answers) {
					if (!isDeepStrictEqual(answer, { draft, mail })) continue;
					const key = callerKeyOf({ kind: "person", person });
					const may = await things.answerOf({ workspace, thing, callerKey: key }, ctx);
					if (may?.ticks.includes("approve")) return undefined;
				}
				return {
					outcome: "refused",
					note: "Nobody who may approve emails from this mailbox said yes. That takes the Editor role where the mailbox lives, not only in this conversation.",
				};
			}

			async function handOver(draft: string, { mail }: KeptDraft, ctx: Context): Promise<Outcome> {
				const { since, before } = await (await ctx.get(Store, {})).handOver({ draft }, ctx);
				let mayHaveGone = before;
				const ask = (question: (box: AgentMailbox) => Promise<string | undefined>): Promise<Outcome> =>
					client(ctx)
						.then(question)
						.then((note) => (note === undefined ? UNCLEAR : { outcome: "sent", note }), asOutcome);
				for (const wait of [...PAUSES_MS, null]) {
					// AgentMailbox may have forgotten an older key, and would send a second copy under it.
					if (epochNow() - since < KEY_KNOWN_MS) {
						const outcome = await ask((box) => box.send(mail, draft));
						if (outcome.outcome === "sent") return outcome;
						// A limit, or keys that no longer work, say nothing about an earlier try.
						if (outcome.outcome === "refused" && !mayHaveGone) return outcome;
						mayHaveGone = true;
					}
					const taken = await ask((box) => box.sentUnder(draft, mail.from));
					if (taken.outcome === "sent") return taken;
					if (wait !== null) await pause(wait);
				}
				return UNCLEAR;
			}
		},
	});

	contribute(host, mailPlugin.id("rounds"), (self) => {
		const runtime = self.registry(ServerRuntime);
		self.open(
			async () => {
				const stop = new AbortController();
				const context = withAbortSignal(stop.signal, BACKGROUND_CONTEXT);
				const round = () =>
					runtime.value.host
						.root(async (ctx) => {
							await (await ctx.get(Store, {})).sweep(ctx);
							await lookAtAll(ctx);
						}, context)
						.catch((error) => {
							if (!stop.signal.aborted) reportError("agentmailbox: a round failed", error, context);
						});
				const timer = setInterval(round, LOOK_EVERY_MS);
				void round();
				return () => {
					clearInterval(timer);
					stop.abort();
				};
			},
			(close) => close(),
		);
		return {};
	});
});

const READ = agentTool(MailboxKind.name, "read");

const UNCLEAR: Outcome = {
	outcome: "unclear",
	note: "AgentMailbox didn't say what became of this email. It may have gone or not.",
};

/** What the agent is told when an email starts it. Only words of the mailbox's own people stand in it. */
export function startText({
	address,
	email,
	task,
}: {
	readonly address: string;
	readonly email: string;
	readonly task: string;
}): string {
	return `A new email came in to ${address}. Read it with ${READ}(${JSON.stringify({ mailbox: address, email })}).

What to do with it:
${task}`;
}

/** Looks at each mailbox by itself: one that takes long keeps no other waiting. */
async function lookAtAll(ctx: Context): Promise<void> {
	const all = await (await ctx.get(Store, {})).connected({}, ctx);
	await Promise.all(
		all.map(async (thing) => {
			try {
				const mailbox = await ctx.get(MailboxKind.contract, { workspace: await placeOf(thing, ctx), thing });
				await withTicks(mailbox, "approve")?.look(ctx);
			} catch (error) {
				// An archived place lets nobody in. Its mailbox is looked at again once the place is back.
				if (isChordError(error, "forbidden") || ctx.abortSignal?.aborted) return;
				reportError("agentmailbox: a look for new email failed", error, ctx);
			}
		}),
	);
}

async function placeOf(thing: MailboxId, ctx: Context): Promise<WorkspaceId> {
	return (await ctx.get(ThingPlace, { thing })).workspace.value;
}

/** Received emails, the newest first, as far back as a new one can stand. */
async function newest(client: AgentMailbox, before: KeptValue, now: EpochMs, ctx: Context): Promise<Received[]> {
	const all: Received[] = [];
	for (let page = 1; page <= PAGES_MAX; page++) {
		const listed = await client.received({ uuid: before.uuid, page, unread: false });
		ctx.abortSignal?.throwIfAborted();
		all.push(...listed);
		if (listed.length < PAGE || isCaughtUp(before, listed, now)) break;
	}
	return all;
}

async function kindOf(workspace: WorkspaceId, ctx: Context) {
	return (await ctx.get(WorkspaceKindOf, { workspace })).kind.value;
}

function agentOf(caller: Caller): SessionId {
	if (caller.kind !== "agent") throw forbidden("agentmailbox: only an agent writes emails");
	return caller.session;
}

function oneLine(text: string): string {
	return visible(text).replace(/\s+/g, " ").trim();
}

function asOutcome(error: unknown): Outcome {
	if (!(error instanceof MailboxError)) throw error;
	return error.problem === "away" ? UNCLEAR : { outcome: "refused", note: error.message };
}

/** Runs `work`, with AgentMailbox's refusals in words for whoever asked. */
async function told<T>(work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error) {
		if (!(error instanceof MailboxError)) throw error;
		throw invalid("args", `agentmailbox: ${error.message}`, { message: messages.message("said", error.message) });
	}
}

/** Runs `work` and answers what went wrong, in words, or `null`. Whoever asked and left isn't something wrong. */
async function troubleIn(work: () => Promise<void>, ctx: Context): Promise<string | null> {
	try {
		await work();
		return null;
	} catch (error) {
		if (error instanceof MailboxError) return error.message;
		if (ctx.abortSignal?.aborted) throw error;
		reportError("agentmailbox: a look for new email failed", error, ctx);
		return "Something went wrong at the last look. The server's log says what.";
	}
}
