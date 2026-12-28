// Connecting a mailbox, who may do what with it, and where its keys are.

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type Reference,
	type Rung,
} from "@earendil-works/pi-roam/v1";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { person, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import type { Keys } from "../contract.ts";
import { Store } from "../store.ts";
import { OWN } from "./stand-in.ts";
import { World } from "./start.ts";

const DAY = 24 * 60 * 60_000;

let world: World;
beforeEach(async () => {
	world = await World.start({ connected: false });
});
afterEach(() => world.close());

const connect = (keys = world.mail.keys) => world.manage((mailbox, ctx) => mailbox.connect!(keys, ctx));
const now = () =>
	world.manage(async ({ address, trouble, inbox, asks, starts }) => ({
		address: address!.value,
		trouble: trouble!.value,
		subjects: inbox!.value.map(({ subject }) => subject),
		asks: asks!.value,
		starts: starts!.value,
	}));

const EMPTY = { address: null, trouble: null, subjects: [], asks: true, starts: null };

const inStore = <T>(work: (store: Reference<typeof Store>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
	world.server.host.root(async (ctx) => work(await ctx.get(Store, {}), ctx), context);

/** Keeps one more secret for the mailbox, as old keys are kept, and answers whether it is still there. */
async function anotherSecret(): Promise<() => Promise<boolean>> {
	const thing = world.mailbox;
	const asServer = <T>(work: (secrets: Reference<typeof Secrets>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
		world.server.host.root(async (ctx) => work(await ctx.get(Secrets, {}), ctx), context);
	const token = await asServer((secrets, ctx) => secrets.put({ thing, value: new Uint8Array([1]) }, ctx));
	return () =>
		asServer((secrets, ctx) =>
			secrets.get({ thing, token }, ctx).then(
				() => true,
				() => false,
			),
		);
}

/** Has an agent write an email, and answers whether it is still kept. */
async function writtenByAgent(): Promise<() => Promise<boolean>> {
	const session = await world.sessionRunning("return 1;");
	const mail = { to: ["bo@example.com"], subject: "Lunch", text: "One o'clock?" };
	const { draft } = await world.asAgentOf(session, (mailbox, ctx) => mailbox.draft!({ call: 7, mail }, ctx));
	return () => inStore(async (store, ctx) => (await store.draft({ draft }, ctx)) !== null);
}

/** Every file below `folder` as text, one byte a character. */
async function everything(folder: string): Promise<string> {
	const files = await readdir(folder, { recursive: true, withFileTypes: true });
	const read = files
		.filter((file) => file.isFile())
		.map((file) => readFile(join(file.parentPath, file.name), "latin1"));
	return (await Promise.all(read)).join("\n");
}

describe("connecting", () => {
	it("shows the address and what is there, and asks before sending", async () => {
		world.mail.arrives({ subject: "Welcome" });
		assert.deepEqual(await now(), EMPTY);
		await connect();
		assert.deepEqual(await now(), { ...EMPTY, address: OWN, subjects: ["Welcome"] });
	});

	it("shows an email as read once it was opened, unless the keys may not mark it", async () => {
		const email = world.mail.arrives();
		const isUnreadOnceOpened = async (keys: Keys) => {
			await connect(keys);
			await world.manage((mailbox, ctx) => mailbox.open!({ email }, ctx));
			return world.manage(async ({ inbox }) => inbox!.value[0]!.unread);
		};
		assert.ok(await isUnreadOnceOpened(world.mail.agentKeys("mailboxes:read", "messages:read")));
		assert.ok(!(await isUnreadOnceOpened(world.mail.keys)));
	});

	it("says why it can't, and changes nothing: wrong keys, keys of several mailboxes, no answer", async () => {
		const says = async (keys = world.mail.keys) => {
			const error = await connect(keys).then(
				() => assert.fail("connected"),
				(error: Error) => error,
			);
			return error.message;
		};
		assert.match(await says({ clientId: "client-1", clientSecret: "guessed" }), /doesn't accept these keys/);
		world.mail.opens.push("other@acme.agentmailbox.to");
		assert.match(await says(), /open 2 mailboxes/);
		world.mail.opens.length = 0;
		assert.match(await says(), /open no mailbox/);
		world.mail.down = true;
		assert.match(await says(), /didn't answer/);
		assert.deepEqual(await now(), EMPTY);
	});

	it("takes an address once: with a second mailbox for it, two agents would answer each email", async () => {
		await connect();
		const at = await world.anotherMailbox();
		const connectOther = () =>
			world.asHeldBy(world.owner, (mailbox, ctx) => mailbox.connect!(world.mail.keys, ctx), at);
		await assert.rejects(connectOther(), /connected to ada@acme\.agentmailbox\.to already/);
		await world.manage((mailbox, ctx) => mailbox.disconnect!(ctx));
		await connectOther();
		await assert.rejects(connect(), /already/);
		assert.deepEqual(await now(), EMPTY);
	});

	it("keeps the keys where nobody reads them: no page, no agent, no file in the clear", async () => {
		await connect();
		const { clientId, clientSecret } = world.mail.keys;
		await world.restart();
		await world.look();
		assert.equal((await now()).address, OWN);
		const session = await world.sessionRunning(`return {
			tools: await api("agentmailbox__mailbox"),
			emails: await tools.agentmailbox__mailbox__list({}) };`);
		await world.tell(session);
		const seen = JSON.stringify([await world.answerIn(session), await now()]);
		assert.match(seen, /ada@acme\.agentmailbox\.to|agentmailbox__mailbox__list/);
		const files = await everything(world.server.dataDir);
		assert.ok(files.includes(OWN), "the address is in the files, so the search does find things");
		for (const text of [seen, files]) {
			assert.ok(!text.includes(clientSecret));
			assert.ok(!text.includes(Buffer.from(`${clientId}:${clientSecret}`).toString("base64")));
		}
	});

	it("says so when AgentMailbox stops taking the keys, and goes on with new ones", async () => {
		await connect();
		const keys = world.mail.changeKeys();
		await world.look();
		assert.match((await now()).trouble ?? "", /doesn't accept these keys/);
		const isOldThere = await anotherSecret();
		assert.ok(await isOldThere());
		await connect(keys);
		assert.ok(!(await isOldThere()));
		world.mail.arrives({ subject: "After" });
		await world.look();
		const { trouble, subjects } = await now();
		assert.deepEqual([trouble, subjects], [null, ["After"]]);
	});

	it("forgets everything when disconnected, and stops looking", async () => {
		await connect();
		const areKeysThere = await anotherSecret();
		world.mail.arrives();
		await world.manage(async (mailbox, ctx) => {
			await mailbox.setAsks!({ asks: false }, ctx);
			await mailbox.setStarts!({ starts: { from: ["@example.com"], task: "Answer it." } }, ctx);
			await mailbox.disconnect!(ctx);
		});
		assert.deepEqual(await now(), EMPTY);
		assert.ok(!(await areKeysThere()));
		assert.deepEqual(await inStore((store, ctx) => store.connected({}, ctx)), []);
		const asked = world.mail.asked.length;
		await world.look();
		assert.equal(world.mail.asked.length, asked);
	});

	it("goes on with what it has after somebody left while connecting it anew", async () => {
		await connect();
		const isLeftoverThere = await anotherSecret();
		const wanted = "desk@acme.agentmailbox.to";
		await inStore((store, ctx) => store.setConnected({ mailbox: world.mailbox, address: wanted }, ctx));
		world.mail.arrives({ subject: "After" });
		await world.look();
		assert.deepEqual(await now(), { ...EMPTY, address: OWN, subjects: ["After"] });
		assert.ok(!(await isLeftoverThere()));
		const { thing: other } = await world.anotherMailbox();
		const canTake = (address: string) =>
			inStore((store, ctx) => store.setConnected({ mailbox: other, address }, ctx));
		assert.deepEqual([await canTake(OWN), await canTake(wanted)], [false, true]);
	});

	it("forgets the keys somebody left behind even when another mailbox has its address by now", async () => {
		await connect();
		const isLeftoverThere = await anotherSecret();
		const { thing: other } = await world.anotherMailbox();
		await inStore(async (store, ctx) => {
			await store.setConnected({ mailbox: world.mailbox, address: "front@acme.agentmailbox.to" }, ctx);
			await store.setConnected({ mailbox: other, address: OWN }, ctx);
		});
		await world.look();
		assert.match((await now()).trouble ?? "", /connected to ada@acme\.agentmailbox\.to already/);
		assert.ok(!(await isLeftoverThere()));
	});

	it("frees the address after somebody left while connecting or disconnecting it", async () => {
		const areKeysThere = await anotherSecret();
		await inStore((store, ctx) => store.setConnected({ mailbox: world.mailbox, address: OWN }, ctx));
		await world.look();
		assert.deepEqual(await inStore((store, ctx) => store.connected({}, ctx)), []);
		assert.ok(!(await areKeysThere()));
		assert.deepEqual(await now(), EMPTY);
	});

	/** Somebody connects it, and AgentMailbox takes until `answers()` to say what is in the mailbox. */
	async function slowConnect() {
		const listing = Promise.withResolvers<void>();
		world.mail.listing = listing.promise;
		const connecting = connect();
		while (!world.mail.asked.includes("GET /mailboxes/messages")) await pause(10);
		world.mail.listing = Promise.resolve();
		return { connecting, answers: listing.resolve };
	}

	it("leaves the new keys alone when it is looked at while somebody connects it", async () => {
		const { connecting, answers } = await slowConnect();
		const isNewThere = await anotherSecret();
		await world.look();
		assert.ok(await isNewThere());
		answers();
		await connecting;
		assert.equal((await now()).address, OWN);
	});

	it("goes on with the keys of whoever connects it last, however slow the first is", async () => {
		const { connecting, answers } = await slowConnect();
		const last = connect(world.mail.another());
		await Promise.race([last, pause(500)]);
		answers();
		await Promise.all([connecting, last]);
		await world.restart();
		await world.look();
		assert.deepEqual(await now(), { ...EMPTY, address: "desk-1@acme.agentmailbox.to" });
	});

	it("is disconnected when somebody disconnects it while another person connects it", async () => {
		const { connecting, answers } = await slowConnect();
		const last = world.manage((mailbox, ctx) => mailbox.disconnect!(ctx));
		await Promise.race([last, pause(500)]);
		answers();
		await Promise.all([connecting, last]);
		assert.deepEqual(await now(), EMPTY);
		assert.deepEqual(await inStore((store, ctx) => store.connected({}, ctx)), []);
	});

	it("forgets an email an agent wrote after 30 days, connected or not", async () => {
		await connect();
		const isWritten = await writtenByAgent();
		await world.manage((mailbox, ctx) => mailbox.disconnect!(ctx));
		const now = Date.now;
		mock.method(Date, "now", () => now() + 29 * DAY);
		await inStore((store, ctx) => store.sweep(ctx));
		assert.ok(await isWritten());
		mock.method(Date, "now", () => now() + 31 * DAY);
		await world.restart();
		while (await isWritten()) await pause(50);
	});

	it("goes with its keys and its emails when it is deleted", async () => {
		await connect();
		const areKeysThere = await anotherSecret();
		const isWritten = await writtenByAgent();
		const isConnected = () => inStore(async (store, ctx) => (await store.connected({}, ctx)).length > 0);
		const isThere = async () => (await isConnected()) || (await isWritten()) || (await areKeysThere());
		assert.ok((await isConnected()) && (await isWritten()) && (await areKeysThere()));
		const things = await thingsStore(world.server.host, context);
		await things.remove({ workspace: world.home, thing: world.mailbox }, context);
		while (await isThere()) await pause(50);
	});
});

describe("who may do what", () => {
	const as = async (role: Rung) => {
		const who = await person(world.server, { name: role, in: [world.home], role }, context);
		return world.asHeldBy(who, async ({ granted, look }) => ({
			read: granted.has("read"),
			look: look !== undefined,
			approve: granted.has("approve"),
			manage: granted.has("manage"),
		}));
	};

	it("lets a viewer read, an editor look now and say yes, and only an admin manage", async () => {
		await connect();
		assert.deepEqual(await as("viewer"), { read: true, look: false, approve: false, manage: false });
		assert.deepEqual(await as("editor"), { read: true, look: true, approve: true, manage: false });
		assert.deepEqual(await as("admin"), { read: true, look: true, approve: true, manage: true });
	});

	it("lets no person write an email as the agent, and no agent change the mailbox or have it looked at", async () => {
		await connect();
		await world.manage(async (mailbox) => {
			assert.equal(mailbox.draft, undefined);
			assert.equal(mailbox.send, undefined);
		});
		const session = await world.sessionRunning("return 1;");
		await world.asAgentOf(session, async (mailbox) => {
			assert.ok(mailbox.draft !== undefined);
			const { look, connect, disconnect, setAsks, setStarts } = mailbox;
			for (const each of [look, connect, disconnect, setAsks, setStarts]) assert.equal(each, undefined);
		});
	});
});
