// A real Pi Roam server with the add-on, an AgentMailbox stand-in, and a connected mailbox at a place with agents.

import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { mock } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	type Reference,
	Request,
	type RequestId,
	RequestInbox,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { makeThing, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	AgentConversation,
	AgentKind,
	SessionDefaultsKind,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { type Mail, type MailboxId, MailboxKind } from "../contract.ts";
import { type StandIn, standIn } from "./stand-in.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const NOT_SHIPPED = /^(\.|node_modules$|test$)/;

type Root<T> = (ctx: Context) => Promise<T>;
export type MailboxRef = Reference<typeof MailboxKind.contract>;

export class World {
	server: TestServer;
	readonly mail: StandIn;
	readonly owner: PagePerson;
	readonly home: WorkspaceId;
	readonly mailbox: MailboxId;
	/** What the server's log says went wrong. */
	readonly problems: string[];
	readonly #folder: string;

	private constructor(server: TestServer, mail: StandIn, owner: PagePerson, problems: string[], at: Made) {
		this.server = server;
		this.mail = mail;
		this.owner = owner;
		this.problems = problems;
		this.#folder = at.folder;
		this.home = at.home;
		this.mailbox = at.mailbox;
	}

	static async start({ connected = true } = {}): Promise<World> {
		const problems: string[] = [];
		mock.method(console, "error", (line: string) => void problems.push(line));
		const mail = await standIn();
		process.env.AGENTMAILBOX_API_URL = mail.site.api;
		process.env.AGENTMAILBOX_TOKEN_URL = mail.site.token;
		const folder = await realpath(await mkdtemp(join(tmpdir(), "agentmailbox-test-")));
		const addon = join(folder, "agentmailbox");
		await cp(ROOT, addon, { recursive: true, filter: (path) => !NOT_SHIPPED.test(relative(ROOT, path)) });
		const server = await testServer({ plugins: [addon, TEST_MODEL_PROVIDER] }, context);
		const owner = await machineOwner(server, context);
		const { home, mailbox } = await server.host.root(async (ctx) => {
			const home = await makePlace("Home", owner, folder, ctx);
			return { home, mailbox: await makeMailbox(home, owner, ctx) };
		}, context);
		const world = new World(server, mail, owner, problems, { folder, home, mailbox });
		if (connected) await world.manage((mailbox, ctx) => mailbox.connect!(mail.keys, ctx));
		return world;
	}

	/** Ends it, and fails when anything went wrong that the test didn't take out of `problems`. */
	async close(): Promise<void> {
		const { errors } = this.server;
		await this.server.close(context);
		await this.mail.close();
		await rm(this.#folder, { recursive: true, force: true });
		mock.restoreAll();
		assert.deepEqual([...errors, ...this.problems], []);
	}

	async restart(): Promise<void> {
		this.server = await this.server.restart(context);
	}

	async as<T>(who: PagePerson, work: Root<T>): Promise<T> {
		return (await this.server.client(who, context)).root(work, context);
	}

	/** The mailbox as `who` holds it, where it lives. */
	asHeldBy<T>(
		who: PagePerson,
		work: WithMailbox<T>,
		{ workspace = this.home, thing = this.mailbox } = {},
	): Promise<T> {
		return this.as(who, async (ctx) => work(await ctx.get(MailboxKind.contract, { workspace, thing }), ctx));
	}

	/** The mailbox as the agent of `session` holds it. */
	async asAgentOf<T>(
		session: SessionId,
		work: WithMailbox<T>,
		{ thing = this.mailbox, under = context } = {},
	): Promise<T> {
		const at = { workspace: this.placeOf(session), thing };
		const agent = await this.server.client({ kind: "worker", session }, context);
		return agent.root(async (ctx) => work(await ctx.get(MailboxKind.contract, at), ctx), under);
	}

	manage<T>(work: WithMailbox<T>): Promise<T> {
		return this.asHeldBy(this.owner, work);
	}

	/** One more mailbox, with an address of its own, in `workspace` or in a place of its own. */
	async anotherMailbox(
		workspace?: WorkspaceId,
	): Promise<{ readonly workspace: WorkspaceId; readonly thing: MailboxId }> {
		const at = await this.server.host.root(async (ctx) => {
			const place = workspace ?? (await makePlace("Other", this.owner, this.#folder, ctx));
			return { workspace: place, thing: await makeMailbox(place, this.owner, ctx) };
		}, context);
		await this.asHeldBy(this.owner, (mailbox, ctx) => mailbox.connect!(this.mail.another(), ctx), at);
		return at;
	}

	/** Archives the mailbox's place with everything in it, or brings it back. */
	async setHomeArchived(archived: boolean): Promise<void> {
		const things = await thingsStore(this.server.host, context);
		await things.setArchived({ parent: things.pi, workspace: this.home, archived }, context);
	}

	look(): Promise<null> {
		return this.manage((mailbox, ctx) => mailbox.look!(ctx));
	}

	/** A conversation whose agent runs `code` once told to, then says "Done.". */
	async sessionRunning(code: string): Promise<SessionId> {
		const model = await this.modelSaying([callAnswer("codemode", { code }), "Done."]);
		const by = { kind: "person", person: this.owner.person } as const;
		return this.server.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const args = { workspace: this.home, name: "Errands", input: { model }, by };
			return sessionOf((await makeWorkspace(things, SessionWorkspace, args, ctx)).workspace);
		}, context);
	}

	/** What the agents of conversations made from now on say. */
	async newConversationsRun(script: Parameters<typeof testModelProvider>[1]["script"]): Promise<void> {
		const model = await this.modelSaying(script);
		await this.as(this.owner, async (ctx) => {
			const here = { workspace: this.home, kind: SessionDefaultsKind.name, from: "here" } as const;
			const { list } = await ctx.get(ThingsList, here);
			const [row] = (await until(list, ({ rows }) => rows.length > 0, within("the place's defaults", ctx))).rows;
			const thing = idOf(SessionDefaultsKind, row!)!;
			const defaults = await ctx.get(SessionDefaultsKind.contract, { workspace: this.home, thing });
			await defaults.setFields!({ model }, ctx);
		});
	}

	async modelSaying(script: Parameters<typeof testModelProvider>[1]["script"]) {
		const provider = await testModelProvider(this.server, { workspace: this.home, by: this.owner, script }, context);
		return { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	}

	tell(session: SessionId, text = "Go."): Promise<unknown> {
		return this.as(this.owner, async (ctx) => {
			const feed = withTicks(await mainOf(session, ctx), "send")!;
			return feed.submit({ parts: [text], whenBusy: "steer", requestId: uuidv7() }, ctx);
		});
	}

	/** What the conversation holds once its agent has said its last words. */
	answerIn(session: SessionId): Promise<ConversationView> {
		return this.seen(session, (view) =>
			view.entries.some((entry) => entry.kind === "pi.assistant" && wordsOf(entry) === "Done."),
		);
	}

	seen(session: SessionId, when: (view: ConversationView) => boolean): Promise<ConversationView> {
		return this.as(this.owner, async (ctx) => {
			const read = withTicks(await mainOf(session, ctx), "read")!;
			const isThere = (view: unknown) => view !== null && when(view as ConversationView);
			return (await until(read.view, isThere, within("what the conversation should hold", ctx))) as ConversationView;
		});
	}

	/** The questions `who` may answer now, once there are `count`. */
	questions(count: number, who = this.owner): Promise<RequestId[]> {
		return this.as(who, async (ctx) => {
			const inbox = await ctx.get(RequestInbox, {});
			const watching = await inbox.revision.watch(ctx);
			try {
				for (;;) {
					const revision = inbox.revision.value;
					const { rows } = await inbox.actionablePage({ limit: 10 }, ctx);
					if (rows.length >= count) return rows.map(({ request }) => request);
					await until(inbox.revision, (now) => now !== revision, within(`${count} questions`, ctx));
				}
			} finally {
				await watching.stop();
			}
		});
	}

	/** What the person is asked: the email as their card shows it. */
	shown(request: RequestId): Promise<{ readonly draft: string; readonly mail: Mail }> {
		return this.as(this.owner, async (ctx) => {
			const view = await (await ctx.get(Request, { request })).read!({}, ctx);
			return view!.input as { draft: string; mail: Mail };
		});
	}

	/** Says yes to the email in `request`, or to that email with `other` words in it. */
	async sayYes(request: RequestId, who = this.owner, other: Partial<Mail> = {}): Promise<void> {
		const { draft, mail } = await this.shown(request);
		const answer = { draft, mail: { ...mail, ...other } };
		await this.as(who, async (ctx) => (await ctx.get(Request, { request })).answer!({ answer }, ctx));
	}

	async sayNo(request: RequestId, why?: string): Promise<void> {
		const said = why === undefined ? {} : { why };
		await this.as(this.owner, async (ctx) => (await ctx.get(Request, { request })).decline!(said, ctx));
	}

	/** A conversation is a place too, and its id is the place's. */
	placeOf(session: SessionId): WorkspaceId {
		return session as string as WorkspaceId;
	}

	/** The conversations at the mailbox's place, or at another. */
	conversations(workspace = this.home): Promise<{ readonly name: string; readonly session: SessionId }[]> {
		return this.server.host.root(async (ctx) => {
			const children = await (await ctx.get(Workspace, { workspace })).children.watch(ctx);
			const rows = children.value.rows.filter(({ kind }) => kind === SessionWorkspace.name);
			await children.stop();
			return rows.map(({ name, workspace }) => ({ name, session: sessionOf(workspace) }));
		}, context);
	}
}

type Made = { readonly folder: string; readonly home: WorkspaceId; readonly mailbox: MailboxId };

type Context = Ctx<PiRoamPrincipal>;

type WithMailbox<T> = (mailbox: MailboxRef, ctx: Context) => Promise<T>;

/** Makes a project named `name`, which keeps its files in a folder below `folder`. */
async function makePlace(name: string, owner: PagePerson, folder: string, ctx: Context): Promise<WorkspaceId> {
	const by = { kind: "person", person: owner.person } as const;
	const files = join(folder, name);
	await mkdir(files);
	const things = await ctx.get(Things, {});
	const input = { folder: ids.folder(files) };
	return (await makeWorkspace(things, Project, { workspace: await things.pi({}, ctx), name, input, by }, ctx))
		.workspace;
}

async function makeMailbox(workspace: WorkspaceId, owner: PagePerson, ctx: Context): Promise<MailboxId> {
	const by = { kind: "person", person: owner.person } as const;
	const vault = await ctx.get(OneThing, { kind: FileVaultKind.name });
	await until(vault.thing, (thing) => thing !== "", within("the place Roam keeps secrets", ctx));
	const made = { workspace, name: "Mailbox", input: {}, by };
	return (await makeThing(await ctx.get(Things, {}), MailboxKind, made, ctx)).thing;
}

async function mainOf(session: SessionId, ctx: Context) {
	const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent", ctx))).rows;
	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
	const main = (await until(agent.main, (key) => key !== null, within("the main conversation", ctx)))!;
	return ctx.get(AgentConversation, { session, conversation: main });
}

export function wordsOf(entry: EntryRecord): string {
	const message = entry.model?.[0];
	if (message === undefined || !("content" in message) || typeof message.content === "string")
		return message !== undefined && "content" in message ? String(message.content) : "";
	return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** What the agent's last script answered it. */
export function toolAnswer(view: ConversationView): string {
	return wordsOf(view.entries.filter((entry) => entry.kind === "pi.tool-result").at(-1) as EntryRecord);
}
